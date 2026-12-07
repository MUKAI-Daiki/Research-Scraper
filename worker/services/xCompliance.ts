import { batchInChunks } from '../lib/db';
import { envPositiveInt } from '../lib/searchLimits';

const LOOKUP_BATCH = 100;
const FETCH_TIMEOUT_MS = 15_000;
const REMOVED_PLACEHOLDER =
  '［この投稿はX上で削除・非公開化等により利用できなくなったため、X開発者ポリシーに基づき本文を削除しました］';

interface XTweet {
  id: string;
  text: string;
  note_tweet?: { text?: string };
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
  raw_metadata: string;
}

export interface ComplianceSummary {
  items: number;
  tweets: number;
  unchanged: number;
  updated: number;
  removed: number;
  skipped: number;
  stopped: string | null;
}

class XApiError extends Error {
  constructor(public status: number, detail: string) {
    super(`X API returned ${status}: ${detail.slice(0, 300)}`);
  }
}

function extractTweetId(row: ItemRow): string | null {
  try {
    const meta = JSON.parse(row.raw_metadata || '{}') as Record<string, unknown>;
    const fromMeta = meta.tweet_id;
    if (typeof fromMeta === 'string' && /^\d+$/.test(fromMeta)) return fromMeta;
    if (typeof fromMeta === 'number') return String(fromMeta);
  } catch {
    // fallback to URL
  }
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

  const url = new URL('https://api.twitter.com/2/tweets');
  url.searchParams.set('ids', ids.join(','));
  url.searchParams.set(
    'tweet.fields',
    'created_at,author_id,text,note_tweet,public_metrics,edit_history_tweet_ids',
  );
  url.searchParams.set('expansions', 'author_id');
  url.searchParams.set('user.fields', 'name,username');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new XApiError(res.status, await res.text());

  const body = (await res.json()) as {
    data?: XTweet[];
    includes?: { users?: XUser[] };
    errors?: XError[];
  };
  for (const t of body.data ?? []) result.tweets.set(t.id, t);
  for (const u of body.includes?.users ?? []) result.users.set(u.id, u);
  for (const e of body.errors ?? []) {
    const id = e.resource_id ?? e.value;
    if (e.resource_type === 'tweet' && id && ids.includes(id)) {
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

/**
 * X 投稿の削除・非公開化・編集を D1 に同期する。
 * 100 件バッチ単位で DB.batch() による更新を行い、D1 パラメータ上限・サブリクエスト数を抑える。
 */
export async function runXComplianceSync(
  db: D1Database,
  env: Pick<Env, 'X_BEARER_TOKEN' | 'COMPLIANCE_RECHECK_HOURS' | 'COMPLIANCE_MAX_PER_RUN'>,
  options?: { tweetIds?: string[] },
): Promise<ComplianceSummary> {
  const token = env.X_BEARER_TOKEN;
  if (!token) throw new Error('X_BEARER_TOKEN is not configured');

  const recheckHours = envPositiveInt(env.COMPLIANCE_RECHECK_HOURS, 24);
  const maxPerRun = envPositiveInt(env.COMPLIANCE_MAX_PER_RUN, 1000);
  const threshold = new Date(Date.now() - recheckHours * 3_600_000).toISOString();

  const targetTweetIds = options?.tweetIds?.filter((id) => /^\d+$/.test(id)) ?? null;

  const res = targetTweetIds && targetTweetIds.length > 0
    ? await db
        .prepare(
          `SELECT id, url, content, author_name, raw_metadata
           FROM scraped_items
           WHERE source_type = 'twitter' AND content_removed_at IS NULL
           ORDER BY compliance_checked_at ASC
           LIMIT ?1`,
        )
        .bind(maxPerRun)
        .all<ItemRow>()
    : await db
        .prepare(
          `SELECT id, url, content, author_name, raw_metadata
           FROM scraped_items
           WHERE source_type = 'twitter'
             AND content_removed_at IS NULL
             AND (compliance_checked_at IS NULL OR compliance_checked_at < ?1)
           ORDER BY compliance_checked_at ASC
           LIMIT ?2`,
        )
        .bind(threshold, maxPerRun)
        .all<ItemRow>();

  const rows = res.results ?? [];
  const targetSet = targetTweetIds && targetTweetIds.length > 0 ? new Set(targetTweetIds) : null;

  const byTweet = new Map<string, ItemRow[]>();
  for (const row of rows) {
    const id = extractTweetId(row);
    if (!id) continue;
    if (targetSet && !targetSet.has(id)) continue;
    const list = byTweet.get(id);
    if (list) list.push(row);
    else byTweet.set(id, [row]);
  }

  const summary: ComplianceSummary = {
    items: rows.length,
    tweets: byTweet.size,
    unchanged: 0,
    updated: 0,
    removed: 0,
    skipped: 0,
    stopped: null,
  };

  try {
    for (const ids of chunk([...byTweet.keys()], LOOKUP_BATCH)) {
      const now = new Date().toISOString();
      const base = await lookupTweets(ids, token);

      const latestIdOf = new Map<string, string>();
      for (const t of base.tweets.values()) {
        const history = t.edit_history_tweet_ids ?? [];
        const latest = history[history.length - 1];
        if (latest && latest !== t.id) latestIdOf.set(t.id, latest);
      }
      const latest = await lookupTweets([...new Set(latestIdOf.values())], token);

      const statements: D1PreparedStatement[] = [];

      for (const tweetId of ids) {
        const group = byTweet.get(tweetId)!;

        if (base.unavailable.has(tweetId)) {
          const removedMeta = JSON.stringify({ tweet_id: tweetId, removed: true });
          for (const row of group) {
            statements.push(
              db
                .prepare(
                  `UPDATE scraped_items
                   SET title = '', content = ?1, author_name = '', raw_metadata = ?2,
                       content_removed_at = ?3, compliance_checked_at = ?3
                   WHERE id = ?4`,
                )
                .bind(REMOVED_PLACEHOLDER, removedMeta, now, row.id),
              db
                .prepare(
                  `UPDATE scat_segments
                   SET text_content = ?1, updated_at = ?2
                   WHERE source_item_id = ?3 OR origin_item_id = ?3`,
                )
                .bind(REMOVED_PLACEHOLDER, now, row.id),
            );
          }
          summary.removed += group.length;
          continue;
        }

        const original = base.tweets.get(tweetId);
        if (!original) {
          summary.skipped += group.length;
          continue;
        }

        const latestId = latestIdOf.get(tweetId);
        let current: XTweet = original;
        let users = base.users;
        if (latestId) {
          if (latest.unavailable.has(latestId)) {
            const removedMeta = JSON.stringify({ tweet_id: tweetId, removed: true });
            for (const row of group) {
              statements.push(
                db
                  .prepare(
                    `UPDATE scraped_items
                     SET title = '', content = ?1, author_name = '', raw_metadata = ?2,
                         content_removed_at = ?3, compliance_checked_at = ?3
                     WHERE id = ?4`,
                  )
                  .bind(REMOVED_PLACEHOLDER, removedMeta, now, row.id),
                db
                  .prepare(
                    `UPDATE scat_segments
                     SET text_content = ?1, updated_at = ?2
                     WHERE source_item_id = ?3 OR origin_item_id = ?3`,
                  )
                  .bind(REMOVED_PLACEHOLDER, now, row.id),
              );
            }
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

        const currentText =
          typeof current.note_tweet?.text === 'string' && current.note_tweet.text.length > 0
            ? current.note_tweet.text
            : current.text;
        const user = current.author_id ? users.get(current.author_id) : undefined;
        const authorName = user
          ? `${user.name} (@${user.username})`
          : String(current.author_id ?? '');
        const metrics = current.public_metrics;
        const nextMeta = JSON.stringify({
          tweet_id: tweetId,
          ...(current.note_tweet?.text ? { is_note_tweet: true } : {}),
          ...(latestId ? { latest_tweet_id: latestId } : {}),
          ...(metrics
            ? {
                retweets: metrics.retweet_count ?? 0,
                likes: metrics.like_count ?? 0,
                replies: metrics.reply_count ?? 0,
                quotes: metrics.quote_count ?? 0,
              }
            : {}),
        });

        for (const row of group) {
          if (row.content !== currentText || row.author_name !== authorName) {
            statements.push(
              db
                .prepare(
                  `UPDATE scraped_items
                   SET content = ?1, author_name = ?2, raw_metadata = ?3, compliance_checked_at = ?4
                   WHERE id = ?5`,
                )
                .bind(currentText, authorName, nextMeta, now, row.id),
            );
            summary.updated += 1;
          } else {
            statements.push(
              db
                .prepare('UPDATE scraped_items SET compliance_checked_at = ?1 WHERE id = ?2')
                .bind(now, row.id),
            );
            summary.unchanged += 1;
          }
        }
      }

      if (statements.length > 0) {
        await batchInChunks(db, statements, 40);
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ message: 'xComplianceSync stopped', error: err instanceof Error ? err.message : String(err) }));
    summary.stopped = err instanceof XApiError ? `x_api_${err.status}` : 'internal_error';
  }

  return summary;
}

/**
 * 期限切れセッションおよび 90 日以上前のクォータ台帳を削除する。
 */
export async function cleanupExpiredRecords(db: D1Database): Promise<void> {
  const nowIso = new Date().toISOString();
  const cutoff90d = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?1').bind(nowIso),
    db.prepare('DELETE FROM search_quota_events WHERE created_at < ?1').bind(cutoff90d),
  ]);
}
