import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../appTypes';
import { apiError, UserFacingError } from '../lib/errors';
import { batchInChunks } from '../lib/db';
import { getRoleLimits } from '../lib/searchLimits';
import { getAuthUser, requireAuth } from '../middleware/roles';
import { searchNews } from '../services/newsSearch';
import { reserveQuota, settleQuota } from '../services/quota';
import { searchTwitter, type NormalizedSearchResult } from '../services/xSearch';

const SUPPORTED_SOURCES = ['twitter', 'news'] as const;
type SupportedSource = (typeof SUPPORTED_SOURCES)[number];

const keywordArraySchema = z
  .array(z.string().max(100))
  .max(20)
  .default([])
  .transform((arr) => arr.map((s) => s.trim()).filter(Boolean));

const executeSearchSchema = z.object({
  query_and: keywordArraySchema,
  query_or: keywordArraySchema,
  query_not: keywordArraySchema,
  selected_sources: z.array(z.string()).max(10).default([]),
  limit: z.number().finite().optional(),
});

interface SearchRow {
  id: string;
  user_id: string;
  query_and: string;
  query_or: string;
  query_not: string;
  selected_sources: string;
  total_results: number;
  created_at: string;
}

interface ScrapedItemRow {
  id: string;
  search_id: string;
  user_id: string;
  source_type: string;
  title: string;
  content: string;
  url: string;
  author_name: string;
  published_at: string | null;
  raw_metadata: string;
  created_at: string;
  content_removed_at: string | null;
  compliance_checked_at: string | null;
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function formatSearchRow(row: SearchRow) {
  return {
    id: row.id,
    user_id: row.user_id,
    query_and: parseJsonArray(row.query_and),
    query_or: parseJsonArray(row.query_or),
    query_not: parseJsonArray(row.query_not),
    selected_sources: parseJsonArray(row.selected_sources),
    total_results: row.total_results,
    created_at: row.created_at,
  };
}

function formatItemRow(row: ScrapedItemRow) {
  return {
    ...row,
    raw_metadata: parseJsonObject(row.raw_metadata),
  };
}

export const searchRoutes = new Hono<AppEnv>();

searchRoutes.use('*', requireAuth);

searchRoutes.post('/execute', async (c) => {
  const user = getAuthUser(c);

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = executeSearchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', '検索パラメータの形式または文字数・語数上限を超えています');
  }

  const { query_and: queryAnd, query_or: queryOr, query_not: queryNot, selected_sources: rawSources } =
    parsed.data;

  const invalidSource = rawSources.some(
    (s) => !(SUPPORTED_SOURCES as readonly string[]).includes(s),
  );
  if (invalidSource) {
    return apiError(
      c,
      400,
      'UNSUPPORTED_SOURCE',
      '対応していない検索ソースです（X またはニュースを選択してください）',
    );
  }
  const selectedSources = rawSources as SupportedSource[];

  if (queryAnd.length === 0 && queryOr.length === 0) {
    return c.json({
      search: null,
      items: [],
      quota: null,
      warnings: [],
      message: 'キーワードが指定されていません',
    });
  }

  const roleLimits = getRoleLimits(user.role, c.env);
  const rawLimit = parsed.data.limit ?? 10;
  const requestedLimit = Math.min(Math.max(Math.trunc(rawLimit), 1), roleLimits.maxPerSearch);

  const reservation = await reserveQuota(
    c.env.DB,
    user.id,
    requestedLimit,
    roleLimits.dailyItemLimit,
  );

  if (!reservation.allowed || !reservation.eventId) {
    return apiError(
      c,
      429,
      'QUOTA_EXCEEDED',
      `本日の取得件数の上限（${reservation.dailyLimit}件）に達しました。明日以降に再度お試しください。`,
      {
        quota: {
          daily_used: reservation.dailyUsed,
          daily_limit: reservation.dailyLimit,
          max_per_search: roleLimits.maxPerSearch,
          granted: 0,
        },
      },
    );
  }

  let savedCount = 0;
  try {
    const warnings: string[] = [];
    const limit = reservation.granted;
    if (limit < requestedLimit) {
      warnings.push(`本日の残り枠に合わせて、取得件数を ${limit} 件に調整しました`);
    }

    const wantsTwitter = selectedSources.length === 0 || selectedSources.includes('twitter');
    const wantsNews = selectedSources.length === 0 || selectedSources.includes('news');

    const twitterLimit = wantsTwitter ? (wantsNews ? Math.ceil(limit * 0.4) : limit) : 0;
    const newsLimit = wantsNews ? (wantsTwitter ? limit - twitterLimit : limit) : 0;

    let twitterFailed = false;
    let newsFailed = false;

    const twitterPromise = twitterLimit > 0
      ? searchTwitter(c.env.X_BEARER_TOKEN, queryAnd, queryOr, queryNot, twitterLimit).catch((err) => {
          twitterFailed = true;
          console.error(JSON.stringify({ message: 'Twitter search failed', error: err instanceof Error ? err.message : String(err) }));
          warnings.push('X の検索に失敗しました');
          return [] as NormalizedSearchResult[];
        })
      : Promise.resolve([] as NormalizedSearchResult[]);

    const newsPromise = newsLimit > 0
      ? searchNews(c.env, queryAnd, queryOr, queryNot, newsLimit).catch((err) => {
          newsFailed = true;
          console.error(JSON.stringify({ message: 'News search failed', error: err instanceof Error ? err.message : String(err) }));
          warnings.push(err instanceof UserFacingError ? err.message : 'ニュースの検索に失敗しました');
          return { provider: 'gnews' as const, results: [] as NormalizedSearchResult[] };
        })
      : Promise.resolve({ provider: 'gnews' as const, results: [] as NormalizedSearchResult[] });

    const [twitterResults, newsOutcome] = await Promise.all([twitterPromise, newsPromise]);
    const allAttemptedFailed =
      (twitterLimit === 0 || twitterFailed) &&
      (newsLimit === 0 || newsFailed) &&
      (twitterLimit > 0 || newsLimit > 0);

    if (allAttemptedFailed) {
      return apiError(c, 502, 'UPSTREAM_ERROR', '外部検索APIの呼び出しに失敗しました', { warnings });
    }

    const merged = [...twitterResults, ...newsOutcome.results].slice(0, limit);
    const searchId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    const searchRecord = {
      id: searchId,
      user_id: user.id,
      query_and: queryAnd,
      query_or: queryOr,
      query_not: queryNot,
      selected_sources: selectedSources,
      total_results: merged.length,
      created_at: nowIso,
    };

    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `INSERT INTO searches (id, user_id, query_and, query_or, query_not, selected_sources, total_results, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      ).bind(
        searchId,
        user.id,
        JSON.stringify(queryAnd),
        JSON.stringify(queryOr),
        JSON.stringify(queryNot),
        JSON.stringify(selectedSources),
        merged.length,
        nowIso,
      ),
    ];

    const savedItems = merged.map((r) => {
      const itemId = crypto.randomUUID();
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO scraped_items
           (id, search_id, user_id, source_type, title, content, url, author_name, published_at, raw_metadata, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
        ).bind(
          itemId,
          searchId,
          user.id,
          r.source_type,
          r.title,
          r.content,
          r.url,
          r.author_name,
          r.published_at,
          JSON.stringify(r.raw_metadata),
          nowIso,
        ),
      );
      return {
        id: itemId,
        search_id: searchId,
        user_id: user.id,
        source_type: r.source_type,
        title: r.title,
        content: r.content,
        url: r.url,
        author_name: r.author_name,
        published_at: r.published_at,
        raw_metadata: r.raw_metadata,
        created_at: nowIso,
        content_removed_at: null,
        compliance_checked_at: null,
      };
    });

    if (twitterLimit > 0) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO api_usage_logs (id, user_id, api_type, endpoint, result_count, created_at)
           VALUES (?1, ?2, 'x_api', 'tweets/search/recent', ?3, ?4)`,
        ).bind(crypto.randomUUID(), user.id, twitterResults.length, nowIso),
      );
    }
    if (newsLimit > 0) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO api_usage_logs (id, user_id, api_type, endpoint, result_count, created_at)
           VALUES (?1, ?2, 'news_api', ?3, ?4, ?5)`,
        ).bind(
          crypto.randomUUID(),
          user.id,
          `${newsOutcome.provider}:search`,
          newsOutcome.results.length,
          nowIso,
        ),
      );
    }

    await batchInChunks(c.env.DB, statements, 40);
    savedCount = savedItems.length;

    const finalDailyUsed = reservation.dailyUsed - reservation.granted + savedCount;

    return c.json({
      search: searchRecord,
      items: savedItems,
      quota: {
        daily_used: finalDailyUsed,
        daily_limit: reservation.dailyLimit,
        max_per_search: roleLimits.maxPerSearch,
        granted: reservation.granted,
      },
      warnings,
    });
  } finally {
    await settleQuota(c.env.DB, reservation.eventId, savedCount).catch((err) => {
      console.error(JSON.stringify({ message: 'settleQuota failed', error: err instanceof Error ? err.message : String(err) }));
    });
  }
});

searchRoutes.get('/', async (c) => {
  const user = getAuthUser(c);
  const res = await c.env.DB.prepare(
    `SELECT id, user_id, query_and, query_or, query_not, selected_sources, total_results, created_at
     FROM searches
     WHERE user_id = ?1
     ORDER BY created_at DESC`,
  )
    .bind(user.id)
    .all<SearchRow>();

  return c.json({ searches: (res.results ?? []).map(formatSearchRow) });
});

async function verifySearchOwnership(db: D1Database, searchId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM searches WHERE id = ?1 AND user_id = ?2')
    .bind(searchId, userId)
    .first<{ id: string }>();
  return !!row;
}

searchRoutes.get('/:searchId/items', async (c) => {
  const user = getAuthUser(c);
  const searchId = c.req.param('searchId');

  if (!(await verifySearchOwnership(c.env.DB, searchId, user.id))) {
    return apiError(c, 404, 'NOT_FOUND', '検索セッションが見つかりません');
  }

  const res = await c.env.DB.prepare(
    `SELECT id, search_id, user_id, source_type, title, content, url, author_name,
            published_at, raw_metadata, created_at, content_removed_at, compliance_checked_at
     FROM scraped_items
     WHERE search_id = ?1 AND user_id = ?2
     ORDER BY created_at ASC`,
  )
    .bind(searchId, user.id)
    .all<ScrapedItemRow>();

  return c.json({ items: (res.results ?? []).map(formatItemRow) });
});

searchRoutes.get('/:searchId/codings', async (c) => {
  const user = getAuthUser(c);
  const searchId = c.req.param('searchId');

  if (!(await verifySearchOwnership(c.env.DB, searchId, user.id))) {
    return apiError(c, 404, 'NOT_FOUND', '検索セッションが見つかりません');
  }

  const res = await c.env.DB.prepare(
    `SELECT ic.id, ic.item_id, ic.code_id, ic.user_id, ic.memo, ic.created_at,
            qc.id AS qc_id, qc.user_id AS qc_user_id, qc.name AS qc_name,
            qc.color_hex AS qc_color_hex, qc.description AS qc_description,
            qc.created_at AS qc_created_at
     FROM item_codings ic
     INNER JOIN scraped_items si ON si.id = ic.item_id
     INNER JOIN qualitative_codes qc ON qc.id = ic.code_id
     WHERE si.search_id = ?1 AND ic.user_id = ?2`,
  )
    .bind(searchId, user.id)
    .all<{
      id: string;
      item_id: string;
      code_id: string;
      user_id: string;
      memo: string;
      created_at: string;
      qc_id: string;
      qc_user_id: string;
      qc_name: string;
      qc_color_hex: string;
      qc_description: string;
      qc_created_at: string;
    }>();

  const codings = (res.results ?? []).map((r) => ({
    id: r.id,
    item_id: r.item_id,
    code_id: r.code_id,
    user_id: r.user_id,
    memo: r.memo,
    created_at: r.created_at,
    code: {
      id: r.qc_id,
      user_id: r.qc_user_id,
      name: r.qc_name,
      color_hex: r.qc_color_hex,
      description: r.qc_description,
      created_at: r.qc_created_at,
    },
  }));

  return c.json({ codings });
});

searchRoutes.get('/:searchId/feedback', async (c) => {
  const user = getAuthUser(c);
  const searchId = c.req.param('searchId');

  if (!(await verifySearchOwnership(c.env.DB, searchId, user.id))) {
    return apiError(c, 404, 'NOT_FOUND', '検索セッションが見つかりません');
  }

  const [labelsRes, commentsRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT al.id, al.item_id, al.label_name, al.color_hex
       FROM admin_labels al
       INNER JOIN scraped_items si ON si.id = al.item_id
       WHERE si.search_id = ?1 AND si.user_id = ?2`,
    )
      .bind(searchId, user.id)
      .all<{ id: string; item_id: string; label_name: string; color_hex: string }>(),
    c.env.DB.prepare(
      `SELECT ac.id, ac.item_id, ac.comment_text, ac.created_at
       FROM admin_comments ac
       INNER JOIN scraped_items si ON si.id = ac.item_id
       WHERE si.search_id = ?1 AND si.user_id = ?2
       ORDER BY ac.created_at ASC`,
    )
      .bind(searchId, user.id)
      .all<{ id: string; item_id: string; comment_text: string; created_at: string }>(),
  ]);

  return c.json({
    labels: labelsRes.results ?? [],
    comments: commentsRes.results ?? [],
  });
});
