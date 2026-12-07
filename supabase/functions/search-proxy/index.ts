import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

/**
 * search-proxy
 *
 * 学生の検索リクエストを受け、X API v2 とニュース記事検索 API を呼び出して
 * 共通フォーマットで返す。
 *   - ログイン必須（401）／ @nua.ac.jp のみ（403）／ロール別の取得件数上限（429）
 *   - 対象ソースは X（twitter）とニュース（news）のみ
 *
 * ニュース記事検索 API は環境変数 NEWS_PROVIDER で切り替える。
 *   - "gnews"    : GNews API（https://gnews.io）
 *   - "newsdata" : NewsData.io（https://newsdata.io）※画面に帰属表示が必要
 */

const DEFAULT_LIMIT = 10;
const X_MAX_RESULTS = 100;
const X_MIN_RESULTS = 10;

/** 本システムで検索できるソース */
const SUPPORTED_SOURCES = ["twitter", "news"] as const;
type SupportedSource = typeof SUPPORTED_SOURCES[number];

// ログインを許可するメールアドレス（@nua.ac.jp のみ。サブドメインは不可）
const ALLOWED_EMAIL_PATTERN = /^[^@\s]+@nua\.ac\.jp$/i;

type UserRole = "admin" | "user";

interface RoleLimits {
  /** 1 回の検索で取得できる最大件数 */
  maxPerSearch: number;
  /** 1 日（日本時間）に取得できる最大件数 */
  dailyItemLimit: number;
}

/**
 * ロール別の取得件数上限。
 *   学生（user）          : 1 回 20 件・1 日 100 件
 *   教員・管理者（admin） : 1 回 40 件・1 日 500 件
 * 環境変数で上書きできる。
 */
function getRoleLimits(role: UserRole): RoleLimits {
  return role === "admin"
    ? {
        maxPerSearch: envInt("TEACHER_MAX_PER_SEARCH", 40),
        dailyItemLimit: envInt("TEACHER_DAILY_ITEM_LIMIT", 500),
      }
    : {
        maxPerSearch: envInt("STUDENT_MAX_PER_SEARCH", 20),
        dailyItemLimit: envInt("STUDENT_DAILY_ITEM_LIMIT", 100),
      };
}

interface SearchResult {
  source_type: SupportedSource;
  title: string;
  content: string;
  url: string;
  author_name: string;
  published_at: string | null;
  raw_metadata: Record<string, unknown>;
}

/** 利用者に表示してよい内容のエラー（検索条件の不備など） */
class UserFacingError extends Error {}

function envInt(name: string, fallback: number): number {
  const n = Number(Deno.env.get(name));
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

/** 未設定なら既定値、空文字が設定されていれば「指定なし」を返す */
function envOptional(name: string, fallback: string): string {
  const v = Deno.env.get(name);
  return v === undefined ? fallback : v.trim();
}

/**
 * CORS ヘッダを生成する。
 * ALLOWED_ORIGINS（カンマ区切り）が設定されている場合は、その一覧に含まれる
 * Origin のみを許可する。未設定時は "*"（未ログインの呼び出しは 401 で拒否される）。
 */
function buildCorsHeaders(req: Request): Record<string, string> {
  const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = req.headers.get("Origin") ?? "";
  const allowOrigin = allowed.length === 0
    ? "*"
    : (allowed.includes(origin) ? origin : allowed[0]);

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Client-Info, Apikey",
    "Vary": "Origin",
  };
}

function clampLimit(value: unknown, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return Math.min(DEFAULT_LIMIT, max);
  return Math.min(Math.max(Math.trunc(n), 1), max);
}

function respond(
  body: unknown,
  status: number,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

// ──────────────────────────────────────────────
// X API v2 Recent Search
// ──────────────────────────────────────────────

function buildXQuery(
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
): string {
  const parts: string[] = [];

  if (queryAnd.length > 0) parts.push(queryAnd.join(" "));
  if (queryOr.length > 0) parts.push(`(${queryOr.join(" OR ")})`);
  for (const t of queryNot) parts.push(`-${t}`);
  parts.push("-is:retweet");

  const q = parts.join(" ");
  return q.length > 512 ? q.slice(0, 512) : q;
}

async function searchTwitter(
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
  limit: number,
): Promise<SearchResult[]> {
  const token = Deno.env.get("X_BEARER_TOKEN");
  if (!token) throw new Error("X_BEARER_TOKEN is not configured");

  const query = buildXQuery(queryAnd, queryOr, queryNot);
  if (!query.replace(/-is:retweet/, "").trim()) return [];

  const maxResults = Math.min(Math.max(limit, X_MIN_RESULTS), X_MAX_RESULTS);

  const url = new URL("https://api.twitter.com/2/tweets/search/recent");
  url.searchParams.set("query", query);
  url.searchParams.set("max_results", String(maxResults));
  url.searchParams.set(
    "tweet.fields",
    "created_at,author_id,text,public_metrics",
  );
  url.searchParams.set("expansions", "author_id");
  url.searchParams.set("user.fields", "name,username");

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const text = await res.text();
    console.error(`X API error ${res.status}:`, text);
    throw new Error(`X API returned ${res.status}`);
  }

  const json = await res.json();

  if (!json.data || !Array.isArray(json.data)) return [];

  const usersMap = new Map<string, { name: string; username: string }>();
  if (json.includes?.users) {
    for (const u of json.includes.users) {
      usersMap.set(u.id, { name: u.name, username: u.username });
    }
  }

  return json.data.slice(0, limit).map(
    (tweet: Record<string, unknown>): SearchResult => {
      const user = usersMap.get(tweet.author_id as string);
      const metrics = tweet.public_metrics as Record<string, number> | undefined;

      return {
        source_type: "twitter",
        title: "",
        content: tweet.text as string,
        url: `https://x.com/${user?.username ?? "i"}/status/${tweet.id}`,
        author_name: user
          ? `${user.name} (@${user.username})`
          : String(tweet.author_id ?? ""),
        published_at: (tweet.created_at as string) ?? null,
        raw_metadata: {
          tweet_id: tweet.id,
          ...(metrics
            ? {
                retweets: metrics.retweet_count ?? 0,
                likes: metrics.like_count ?? 0,
                replies: metrics.reply_count ?? 0,
                quotes: metrics.quote_count ?? 0,
              }
            : {}),
        },
      };
    },
  );
}

// ──────────────────────────────────────────────
// ニュース記事検索 API（GNews / NewsData.io）
//
// 旧実装の Gemini API（Grounding with Google Search）は、検索結果の保存・分析・
// リンク収集を禁じる同 API の追加利用規約に適合しないため廃止した
// （システム設計書 5.2 / 7.3 参照）。
// API キーはサーバー側から HTTPS で送信し、URL はログに出力しない。
// ──────────────────────────────────────────────

type NewsProvider = "gnews" | "newsdata";

const NEWS_QUERY_MAX_LENGTH: Record<NewsProvider, number> = {
  gnews: 200,
  newsdata: 512,
};

interface NormalizedArticle {
  provider: NewsProvider;
  articleId: string;
  title: string;
  description: string;
  content: string;
  url: string;
  publishedAt: string | null;
  sourceName: string;
  sourceUrl: string;
  language: string;
  creators: string[];
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** キーワードをダブルクォートで囲む（日本語・記号を含む語を安全に扱うため） */
function quoteTerm(term: string): string {
  const cleaned = term.replace(/["()]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? `"${cleaned}"` : "";
}

function buildNewsQuery(
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
): string {
  const andTerms = queryAnd.map(quoteTerm).filter(Boolean);
  const orTerms = queryOr.map(quoteTerm).filter(Boolean);
  const notTerms = queryNot.map(quoteTerm).filter(Boolean);

  const parts: string[] = [];
  if (andTerms.length > 0) parts.push(andTerms.join(" AND "));
  if (orTerms.length > 0) {
    parts.push(orTerms.length === 1 ? orTerms[0] : `(${orTerms.join(" OR ")})`);
  }
  let q = parts.join(" AND ");
  if (!q) return "";
  for (const t of notTerms) q += ` NOT ${t}`;
  return q;
}

/** NewsData.io の "YYYY-MM-DD HH:MM:SS"（UTC）を ISO 8601 に変換 */
function toIsoDate(value: unknown, timezone?: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  let s = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    const tz = typeof timezone === "string" ? timezone.toUpperCase() : "UTC";
    if (tz !== "UTC") return null;
    s = `${s.replace(" ", "T")}Z`;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toSearchResult(a: NormalizedArticle): SearchResult {
  // 無料プランでは本文が省略・定型文になる場合があるため、要約を優先して使う
  const body = /ONLY AVAILABLE IN/i.test(a.content) ? "" : a.content;
  const content = [a.description, body && body !== a.description ? body : ""]
    .filter(Boolean)
    .join("\n\n");

  return {
    source_type: "news",
    title: a.title,
    content: content || a.title,
    url: a.url,
    author_name: a.sourceName,
    published_at: a.publishedAt,
    raw_metadata: {
      provider: a.provider,
      article_id: a.articleId,
      source_name: a.sourceName,
      source_url: a.sourceUrl,
      language: a.language,
      ...(a.creators.length > 0 ? { creators: a.creators } : {}),
    },
  };
}

interface NewsSearchOptions {
  apiKey: string;
  query: string;
  language: string;
  country: string;
  pageSize: number;
  maxPages: number;
  limit: number;
}

async function searchGNews(o: NewsSearchOptions): Promise<NormalizedArticle[]> {
  const out: NormalizedArticle[] = [];
  for (let page = 1; page <= o.maxPages && out.length < o.limit; page++) {
    const url = new URL("https://gnews.io/api/v4/search");
    url.searchParams.set("q", o.query);
    if (o.language) url.searchParams.set("lang", o.language);
    if (o.country) url.searchParams.set("country", o.country);
    url.searchParams.set("max", String(o.pageSize));
    url.searchParams.set("sortby", "publishedAt");
    if (page > 1) url.searchParams.set("page", String(page));
    url.searchParams.set("apikey", o.apiKey);

    const res = await fetch(url.toString());
    if (!res.ok) {
      console.error(`GNews API error ${res.status} (page ${page}):`, await res.text());
      // 2 ページ目以降の失敗（プランがページングに非対応など）は、取得済みの結果を返す
      if (page > 1) break;
      throw new Error(`GNews API returned ${res.status}`);
    }
    const json = await res.json();
    const articles: Record<string, unknown>[] = Array.isArray(json.articles) ? json.articles : [];

    for (const a of articles) {
      const source = (a.source ?? {}) as Record<string, unknown>;
      out.push({
        provider: "gnews",
        articleId: cleanText(a.id),
        title: cleanText(a.title),
        description: cleanText(a.description),
        content: cleanText(a.content),
        url: cleanText(a.url),
        publishedAt: toIsoDate(a.publishedAt),
        sourceName: cleanText(source.name),
        sourceUrl: cleanText(source.url),
        language: cleanText(a.lang),
        creators: [],
      });
    }
    if (articles.length < o.pageSize) break;
  }
  return out;
}

async function searchNewsData(o: NewsSearchOptions): Promise<NormalizedArticle[]> {
  const out: NormalizedArticle[] = [];
  let nextPage: string | null = null;
  for (let i = 0; i < o.maxPages && out.length < o.limit; i++) {
    const url = new URL("https://newsdata.io/api/1/latest");
    url.searchParams.set("q", o.query);
    if (o.language) url.searchParams.set("language", o.language);
    if (o.country) url.searchParams.set("country", o.country);
    url.searchParams.set("size", String(o.pageSize));
    if (nextPage) url.searchParams.set("page", nextPage);
    url.searchParams.set("apikey", o.apiKey);

    const res = await fetch(url.toString());
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.status !== "success") {
      console.error(`NewsData.io API error ${res.status} (page ${i + 1}):`, JSON.stringify(json));
      if (i > 0) break;
      throw new Error(`NewsData.io API returned ${res.status}`);
    }

    const articles: Record<string, unknown>[] = Array.isArray(json.results) ? json.results : [];
    for (const a of articles) {
      out.push({
        provider: "newsdata",
        articleId: cleanText(a.article_id),
        title: cleanText(a.title),
        description: cleanText(a.description),
        content: cleanText(a.content),
        url: cleanText(a.link),
        publishedAt: toIsoDate(a.pubDate, a.pubDateTZ),
        sourceName: cleanText(a.source_name) || cleanText(a.source_id),
        sourceUrl: cleanText(a.source_url),
        language: cleanText(a.language),
        creators: Array.isArray(a.creator)
          ? a.creator.filter((c): c is string => typeof c === "string")
          : [],
      });
    }
    nextPage = typeof json.nextPage === "string" && json.nextPage ? json.nextPage : null;
    if (!nextPage) break;
  }
  return out;
}

async function searchNews(
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
  limit: number,
): Promise<SearchResult[]> {
  const provider = (Deno.env.get("NEWS_PROVIDER") ?? "gnews").trim().toLowerCase();
  if (provider !== "gnews" && provider !== "newsdata") {
    throw new Error(`Unsupported NEWS_PROVIDER: ${provider}`);
  }
  const apiKey = Deno.env.get("NEWS_API_KEY");
  if (!apiKey) throw new Error("NEWS_API_KEY is not configured");

  const query = buildNewsQuery(queryAnd, queryOr, queryNot);
  if (!query) return [];
  const maxLength = NEWS_QUERY_MAX_LENGTH[provider];
  if (query.length > maxLength) {
    throw new UserFacingError(
      `ニュース検索の条件が長すぎます（キーワード全体で約${maxLength}文字以内にしてください）`,
    );
  }

  const options: NewsSearchOptions = {
    apiKey,
    query,
    language: envOptional("NEWS_LANGUAGE", "ja"),
    country: envOptional("NEWS_COUNTRY", "jp"),
    pageSize: envInt("NEWS_PAGE_SIZE", 10),
    // 教員の 1 回 40 件（ニュース 24 件）を賄えるよう既定 3 ページ。1 ページ = 1 リクエスト
    maxPages: envInt("NEWS_MAX_PAGES", 3),
    limit,
  };

  const articles = provider === "gnews"
    ? await searchGNews(options)
    : await searchNewsData(options);

  const seen = new Set<string>();
  const results: SearchResult[] = [];
  for (const a of articles) {
    if (!a.url || seen.has(a.url)) continue;
    seen.add(a.url);
    results.push(toSearchResult(a));
    if (results.length >= limit) break;
  }
  return results;
}

// ──────────────────────────────────────────────
// Main handler
// ──────────────────────────────────────────────

interface AuthenticatedUser {
  id: string;
  email: string;
}

interface QuotaResult {
  allowed: boolean;
  event_id?: string;
  granted: number;
  daily_used: number;
  daily_limit: number;
}

async function resolveRole(admin: SupabaseClient, userId: string): Promise<UserRole> {
  const { data, error } = await admin
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return data?.role === "admin" ? "admin" : "user";
}

function createAdminClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/**
 * Authorization ヘッダのアクセストークンを検証し、ログインユーザーを返す。
 * anon キー（ログインしていない状態の JWT）や無効なトークンの場合は null。
 */
async function resolveUser(
  admin: SupabaseClient,
  req: Request,
): Promise<AuthenticatedUser | null> {
  const authHeader = req.headers.get("Authorization") ?? "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const { data: { user }, error } = await admin.auth.getUser(match[1]);
    if (error || !user?.id) return null;
    return { id: user.id, email: user.email ?? "" };
  } catch {
    return null;
  }
}

async function logApiUsage(
  admin: SupabaseClient,
  userId: string,
  apiType: "x_api" | "news_api",
  endpoint: string,
  resultCount: number,
): Promise<void> {
  try {
    await admin.from("api_usage_logs").insert({
      user_id: userId,
      api_type: apiType,
      endpoint,
      result_count: resultCount,
    });
  } catch (err) {
    console.error("Failed to log API usage:", err);
  }
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === "string" && s.trim() !== "")
    : [];
}

Deno.serve(async (req: Request) => {
  const cors = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: cors });
  }

  if (req.method !== "POST") {
    return respond({ error: "許可されていないメソッドです", code: "METHOD_NOT_ALLOWED" }, 405, cors);
  }

  try {
    const admin = createAdminClient();

    // ① ログイン必須（未ログイン・anon キーのみの呼び出しは拒否）
    const user = await resolveUser(admin, req);
    if (!user) {
      return respond({ error: "ログインが必要です", code: "UNAUTHENTICATED" }, 401, cors);
    }

    // ② @nua.ac.jp アカウントのみ許可
    if (!ALLOWED_EMAIL_PATTERN.test(user.email)) {
      return respond(
        { error: "本サービスは @nua.ac.jp のアカウントでのみ利用できます", code: "DOMAIN_NOT_ALLOWED" },
        403,
        cors,
      );
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return respond({ error: "リクエスト形式が不正です", code: "BAD_REQUEST" }, 400, cors);
    }

    const queryAnd = toStringArray(body?.query_and);
    const queryOr = toStringArray(body?.query_or);
    const queryNot = toStringArray(body?.query_not);
    const requestedSources = toStringArray(body?.selected_sources);

    // ロール別の上限（1 回あたりの件数は上限に丸める）
    const role = await resolveRole(admin, user.id);
    const roleLimits = getRoleLimits(role);
    const requestedLimit = clampLimit(body?.limit, roleLimits.maxPerSearch);

    // 対象ソースは X とニュースのみ（未指定は両方）
    const selectedSources = requestedSources.filter(
      (s): s is SupportedSource => (SUPPORTED_SOURCES as readonly string[]).includes(s),
    );
    if (requestedSources.length > 0 && selectedSources.length === 0) {
      return respond(
        { error: "対応していない検索ソースです（X またはニュースを選択してください）", code: "UNSUPPORTED_SOURCE" },
        400,
        cors,
      );
    }

    if (queryAnd.length === 0 && queryOr.length === 0) {
      return respond({ results: [], message: "キーワードが指定されていません" }, 200, cors);
    }

    // ③ 1 日あたりの取得件数の上限（外部 API を呼ぶ前に予約。失敗時は安全側に倒して拒否）
    const { data: quotaData, error: quotaError } = await admin.rpc(
      "consume_search_quota",
      {
        p_user_id: user.id,
        p_daily_item_limit: roleLimits.dailyItemLimit,
        p_requested_items: requestedLimit,
      },
    );
    if (quotaError || !quotaData) {
      console.error("consume_search_quota failed:", quotaError);
      return respond({ error: "利用枠の確認に失敗しました", code: "QUOTA_CHECK_FAILED" }, 500, cors);
    }
    const quota = quotaData as QuotaResult;
    if (!quota.allowed) {
      return respond(
        {
          error: `本日の取得件数の上限（${quota.daily_limit}件）に達しました。明日以降に再度お試しください。`,
          code: "QUOTA_EXCEEDED",
          quota: { ...quota, max_per_search: roleLimits.maxPerSearch },
        },
        429,
        cors,
      );
    }

    const warnings: string[] = [];
    const limit = quota.granted;
    if (limit < requestedLimit) {
      warnings.push(`本日の残り枠に合わせて、取得件数を ${limit} 件に調整しました`);
    }

    const wantsTwitter = selectedSources.length === 0 || selectedSources.includes("twitter");
    const wantsNews = selectedSources.length === 0 || selectedSources.includes("news");

    // 両方選択時は X に 40%、ニュースに 60% を割り当てる
    const twitterLimit = wantsTwitter ? (wantsNews ? Math.ceil(limit * 0.4) : limit) : 0;
    const newsLimit = wantsNews ? (wantsTwitter ? limit - twitterLimit : limit) : 0;

    const twitterPromise = twitterLimit > 0
      ? searchTwitter(queryAnd, queryOr, queryNot, twitterLimit).catch((err) => {
          console.error("Twitter search failed:", err);
          warnings.push("X の検索に失敗しました");
          return [] as SearchResult[];
        })
      : Promise.resolve([] as SearchResult[]);

    const newsPromise = newsLimit > 0
      ? searchNews(queryAnd, queryOr, queryNot, newsLimit).catch((err) => {
          console.error("News search failed:", err);
          warnings.push(err instanceof UserFacingError ? err.message : "ニュースの検索に失敗しました");
          return [] as SearchResult[];
        })
      : Promise.resolve([] as SearchResult[]);

    const [twitterResults, newsResults] = await Promise.all([twitterPromise, newsPromise]);
    const merged = [...twitterResults, ...newsResults].slice(0, limit);

    // 利用ログは認証済みユーザーについて必ず記録する
    const logPromises: Promise<void>[] = [];
    if (twitterLimit > 0) {
      logPromises.push(logApiUsage(admin, user.id, "x_api", "tweets/search/recent", twitterResults.length));
    }
    if (newsLimit > 0) {
      const provider = (Deno.env.get("NEWS_PROVIDER") ?? "gnews").trim().toLowerCase();
      logPromises.push(logApiUsage(admin, user.id, "news_api", `${provider}:search`, newsResults.length));
    }
    await Promise.all(logPromises);

    // 予約した件数を、実際に取得できた件数に確定（減額のみ）
    let dailyUsed = quota.daily_used;
    if (merged.length < quota.granted && quota.event_id) {
      const { error: settleError } = await admin.rpc("settle_search_quota", {
        p_event_id: quota.event_id,
        p_item_count: merged.length,
      });
      if (settleError) {
        console.error("settle_search_quota failed:", settleError);
      } else {
        dailyUsed = quota.daily_used - quota.granted + merged.length;
      }
    }

    return respond(
      {
        results: merged,
        quota: {
          daily_used: dailyUsed,
          daily_limit: quota.daily_limit,
          max_per_search: roleLimits.maxPerSearch,
          granted: quota.granted,
        },
        warnings,
      },
      200,
      cors,
    );
  } catch (err) {
    console.error("search-proxy failed:", err);
    return respond({ error: "検索処理に失敗しました", code: "INTERNAL_ERROR" }, 500, cors);
  }
});
