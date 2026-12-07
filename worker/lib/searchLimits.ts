import type { UserRole } from '../appTypes';

export interface RoleLimits {
  maxPerSearch: number;
  dailyItemLimit: number;
}

export function envPositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

export function getRoleLimits(
  role: UserRole,
  env: Pick<
    Env,
    | 'STUDENT_MAX_PER_SEARCH'
    | 'STUDENT_DAILY_ITEM_LIMIT'
    | 'TEACHER_MAX_PER_SEARCH'
    | 'TEACHER_DAILY_ITEM_LIMIT'
  >,
): RoleLimits {
  if (role === 'admin') {
    return {
      maxPerSearch: envPositiveInt(env.TEACHER_MAX_PER_SEARCH, 100),
      dailyItemLimit: envPositiveInt(env.TEACHER_DAILY_ITEM_LIMIT, 500),
    };
  }
  return {
    maxPerSearch: envPositiveInt(env.STUDENT_MAX_PER_SEARCH, 100),
    dailyItemLimit: envPositiveInt(env.STUDENT_DAILY_ITEM_LIMIT, 100),
  };
}

export function getLimitOptions(maxPerSearch: number): number[] {
  const base = [10, 20, 40, 60, 100].filter((n) => n <= maxPerSearch);
  if (base.length === 0) return [maxPerSearch];
  if (!base.includes(maxPerSearch)) base.push(maxPerSearch);
  return base;
}

/**
 * 日本時間（Asia/Tokyo = UTC+9）の「本日 00:00:00.000」に対応する UTC ISO 文字列を返す。
 */
export function getJstDayStartUtcIso(now = new Date()): string {
  const jstOffsetMs = 9 * 60 * 60 * 1000;
  const jstNow = new Date(now.getTime() + jstOffsetMs);
  const jstMidnightUtcMs =
    Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate()) - jstOffsetMs;
  return new Date(jstMidnightUtcMs).toISOString();
}
