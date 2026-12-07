import { getJstDayStartUtcIso } from '../lib/searchLimits';

export interface QuotaReservation {
  allowed: boolean;
  eventId: string | null;
  granted: number;
  dailyUsed: number;
  dailyLimit: number;
}

export async function getDailyUsed(db: D1Database, userId: string): Promise<number> {
  const dayStart = getJstDayStartUtcIso();
  const row = await db
    .prepare(
      'SELECT COALESCE(SUM(item_count), 0) AS daily_used FROM search_quota_events WHERE user_id = ?1 AND created_at >= ?2',
    )
    .bind(userId, dayStart)
    .first<{ daily_used: number }>();
  return Number(row?.daily_used ?? 0);
}

/**
 * D1 の DB.batch を使い、判定・予約記録・当日累計の取得を 1 トランザクション内で原子的に実行する。
 */
export async function reserveQuota(
  db: D1Database,
  userId: string,
  requestedItems: number,
  dailyLimit: number,
): Promise<QuotaReservation> {
  const eventId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const dayStart = getJstDayStartUtcIso();

  const reserveStmt = db
    .prepare(
      `INSERT INTO search_quota_events (id, user_id, item_count, created_at)
       SELECT ?1, ?2,
              MIN(?3, ?4 - COALESCE((SELECT SUM(item_count) FROM search_quota_events
                                     WHERE user_id = ?2 AND created_at >= ?5), 0)),
              ?6
       WHERE ?4 - COALESCE((SELECT SUM(item_count) FROM search_quota_events
                            WHERE user_id = ?2 AND created_at >= ?5), 0) > 0
       RETURNING item_count AS granted`,
    )
    .bind(eventId, userId, requestedItems, dailyLimit, dayStart, nowIso);

  const sumStmt = db
    .prepare(
      'SELECT COALESCE(SUM(item_count), 0) AS daily_used FROM search_quota_events WHERE user_id = ?1 AND created_at >= ?2',
    )
    .bind(userId, dayStart);

  const [reserveRes, sumRes] = await db.batch([reserveStmt, sumStmt]);
  const reservedRow = (reserveRes.results?.[0] ?? null) as { granted: number } | null;
  const sumRow = (sumRes.results?.[0] ?? null) as { daily_used: number } | null;
  const dailyUsed = Number(sumRow?.daily_used ?? 0);

  if (!reservedRow || reservedRow.granted < 1) {
    return {
      allowed: false,
      eventId: null,
      granted: 0,
      dailyUsed,
      dailyLimit,
    };
  }

  return {
    allowed: true,
    eventId,
    granted: Number(reservedRow.granted),
    dailyUsed,
    dailyLimit,
  };
}

/**
 * 予約した件数を実保存件数へ減額確定する（失敗・例外時は 0 で確定）。
 */
export async function settleQuota(
  db: D1Database,
  eventId: string,
  actualCount: number,
): Promise<void> {
  await db
    .prepare('UPDATE search_quota_events SET item_count = MIN(item_count, MAX(?1, 0)) WHERE id = ?2')
    .bind(actualCount, eventId)
    .run();
}
