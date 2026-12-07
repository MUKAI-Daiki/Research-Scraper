/**
 * x-compliance-sync
 *
 * X Developer Policy「Content compliance」への対応。
 * 保存済みの X 投稿（scraped_items.source_type = 'twitter'）を X API で再確認し、
 *   - 削除・非公開化・凍結等で取得できなくなった投稿 → 本文・投稿者名・メタデータを消去
 *   - 編集された投稿 → 最新版の本文に更新
 * する。学生が作成した質的コード・考察メモは保全するため、行自体は削除しない。
 *
 * 呼び出し: pg_cron + pg_net 等から POST で定期実行する（verify_jwt = false）。
 * 認証: ヘッダ `x-cron-secret` を環境変数 COMPLIANCE_CRON_SECRET と照合する。
 *
 * 環境変数:
 *   X_BEARER_TOKEN            X API v2 Bearer Token（必須）
 *   COMPLIANCE_CRON_SECRET    定期実行用の共有シークレット（必須）
 *   COMPLIANCE_RECHECK_HOURS  再確認の間隔（時間、既定 24）
 *   COMPLIANCE_MAX_PER_RUN    1回の実行で確認する最大件数（既定 1000）
 */
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const LOOKUP_BATCH = 100; // GET /2/tweets の ids 上限
const REMOVED_PLACEHOLDER =
  "［この投稿はX上で削除・非公開化等により利用できなくなったため、X開発者ポリシーに基づき本文を削除しました］";

interface XTweet {
  id: string;
  text: string;
  author_id?: string;
  created_at?: string;
  edit_history_tweet_ids?: string[];
  public_metrics?: Record<string, number>;
}

interface XUser {
  id: string;
  name: string;
  username: string;
}

interface XError {
  resource_id?: string;
  value?: string;
  resource_type?: string;
}

interface LookupResult {
  tweets: Map<string, XTweet>;
  users: Map<string, XUser>;
  unavailable: Set<string>;
}

interface ItemRow {
  id: string;
  url: string;
  content: string;
  author_name: string;
  raw_metadata: Record<string, unknown> | null;
}

class XApiError extends Error {
  constructor(public status: number, detail: string) {
    super(`X API returned ${status}: ${detail.slice(0, 300)}`);
  }
}

function envInt(name: string, fallback: number): number {
  const n = Number(Deno.env.get(name));
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function extractTweetId(row: ItemRow): string | null {
  const fromMeta = row.raw_metadata?.tweet_id;
  if (typeof fromMeta === "string" && /^\d+$/.test(fromMeta)) return fromMeta;
  if (typeof fromMeta === "number") return String(fromMeta);
  const m = row.url?.match(/\/status\/(\d+)/);
  return m ? m[1] : null;
}

async function lookupTweets(ids: string[], token: string): Promise<LookupResult> {
  const result: LookupResult = {
    tweets: new Map(),
    users: new Map(),
    unavailable: new Set(),
  };
  if (ids.length === 0) return result;

  const url = new URL("https://api.twitter.com/2/tweets");
  url.searchParams.set("ids", ids.join(","));
  url.searchParams.set(
    "tweet.fields",
    "created_at,author_id,text,public_metrics,edit_history_tweet_ids",
  );
  url.searchParams.set("expansions", "author_id");
  url.searchParams.set("user.fields", "name,username");

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new XApiError(res.status, await res.text());

  const body = await res.json();
  for (const t of (body.data ?? []) as XTweet[]) result.tweets.set(t.id, t);
  for (const u of (body.includes?.users ?? []) as XUser[]) result.users.set(u.id, u);
  for (const e of (body.errors ?? []) as XError[]) {
    const id = e.resource_id ?? e.value;
    if (e.resource_type === "tweet" && id && ids.includes(id)) {
      result.unavailable.add(id);
    }
  }
  return result;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function markRemoved(
  admin: SupabaseClient,
  tweetId: string,
  rowIds: string[],
  now: string,
): Promise<void> {
  const { error } = await admin
    .from("scraped_items")
    .update({
      title: "",
      content: REMOVED_PLACEHOLDER,
      author_name: "",
      raw_metadata: { tweet_id: tweetId, removed: true },
      content_removed_at: now,
      compliance_checked_at: now,
    })
    .in("id", rowIds);
  if (error) throw error;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const secret = Deno.env.get("COMPLIANCE_CRON_SECRET") ?? "";
  const provided = req.headers.get("x-cron-secret") ?? "";
  if (!secret || !safeEqual(provided, secret)) {
    return json({ error: "Unauthorized" }, 401);
  }

  const token = Deno.env.get("X_BEARER_TOKEN");
  if (!token) return json({ error: "X_BEARER_TOKEN is not configured" }, 500);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const recheckHours = envInt("COMPLIANCE_RECHECK_HOURS", 24);
  const maxPerRun = envInt("COMPLIANCE_MAX_PER_RUN", 1000);
  const threshold = new Date(Date.now() - recheckHours * 3_600_000).toISOString();

  const { data, error } = await admin
    .from("scraped_items")
    .select("id, url, content, author_name, raw_metadata")
    .eq("source_type", "twitter")
    .is("content_removed_at", null)
    .or(`compliance_checked_at.is.null,compliance_checked_at.lt.${threshold}`)
    .order("compliance_checked_at", { ascending: true, nullsFirst: true })
    .limit(maxPerRun);

  if (error) {
    console.error("Failed to load items:", error);
    return json({ error: "Failed to load items" }, 500);
  }

  const rows = (data ?? []) as ItemRow[];
  const byTweet = new Map<string, ItemRow[]>();
  for (const row of rows) {
    const id = extractTweetId(row);
    if (!id) continue;
    if (!byTweet.has(id)) byTweet.set(id, []);
    byTweet.get(id)!.push(row);
  }

  const summary = {
    items: rows.length,
    tweets: byTweet.size,
    unchanged: 0,
    updated: 0,
    removed: 0,
    skipped: 0,
    stopped: null as string | null,
  };

  try {
    for (const ids of chunk([...byTweet.keys()], LOOKUP_BATCH)) {
      const now = new Date().toISOString();
      const base = await lookupTweets(ids, token);

      // 編集済み投稿は最新版を追加取得する
      const latestIdOf = new Map<string, string>();
      for (const t of base.tweets.values()) {
        const history = t.edit_history_tweet_ids ?? [];
        const latest = history[history.length - 1];
        if (latest && latest !== t.id) latestIdOf.set(t.id, latest);
      }
      const latest = await lookupTweets([...new Set(latestIdOf.values())], token);

      const unchangedRowIds: string[] = [];

      for (const tweetId of ids) {
        const group = byTweet.get(tweetId)!;
        const rowIds = group.map((r) => r.id);

        if (base.unavailable.has(tweetId)) {
          await markRemoved(admin, tweetId, rowIds, now);
          summary.removed += group.length;
          continue;
        }

        const original = base.tweets.get(tweetId);
        if (!original) {
          // data にも errors にも含まれない場合は判定保留（次回再確認）
          summary.skipped += group.length;
          continue;
        }

        const latestId = latestIdOf.get(tweetId);
        let current: XTweet = original;
        let users = base.users;
        if (latestId) {
          if (latest.unavailable.has(latestId)) {
            await markRemoved(admin, tweetId, rowIds, now);
            summary.removed += group.length;
            continue;
          }
          const latestTweet = latest.tweets.get(latestId);
          if (!latestTweet) {
            summary.skipped += group.length;
            continue;
          }
          current = latestTweet;
          users = latest.users;
        }

        const user = current.author_id ? users.get(current.author_id) : undefined;
        const authorName = user
          ? `${user.name} (@${user.username})`
          : String(current.author_id ?? "");
        const metrics = current.public_metrics;

        const changedRowIds = group
          .filter((r) => r.content !== current.text || r.author_name !== authorName)
          .map((r) => r.id);
        const sameRowIds = rowIds.filter((id) => !changedRowIds.includes(id));
        unchangedRowIds.push(...sameRowIds);
        summary.unchanged += sameRowIds.length;

        if (changedRowIds.length > 0) {
          const { error: updErr } = await admin
            .from("scraped_items")
            .update({
              content: current.text,
              author_name: authorName,
              raw_metadata: {
                tweet_id: tweetId,
                ...(latestId ? { latest_tweet_id: latestId } : {}),
                ...(metrics
                  ? {
                      retweets: metrics.retweet_count ?? 0,
                      likes: metrics.like_count ?? 0,
                      replies: metrics.reply_count ?? 0,
                      quotes: metrics.quote_count ?? 0,
                    }
                  : {}),
              },
              compliance_checked_at: now,
            })
            .in("id", changedRowIds);
          if (updErr) throw updErr;
          summary.updated += changedRowIds.length;
        }
      }

      for (const ids2 of chunk(unchangedRowIds, 200)) {
        const { error: updErr } = await admin
          .from("scraped_items")
          .update({ compliance_checked_at: now })
          .in("id", ids2);
        if (updErr) throw updErr;
      }
    }
  } catch (err) {
    console.error("x-compliance-sync stopped:", err);
    summary.stopped = err instanceof XApiError
      ? `x_api_${err.status}`
      : "internal_error";
    return json(summary, err instanceof XApiError && err.status === 429 ? 200 : 500);
  }

  return json(summary);
});
