import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../appTypes';
import { apiError } from '../lib/errors';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const OPTIONAL_BODY_PATHS = new Set(['/api/auth/logout', '/api/admin/compliance/sync']);

function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * 状態変更リクエストに対する CSRF 防御。
 * 1. Origin（なければ Referer のオリジン部）が APP_ORIGIN と一致しない場合は 403（両方欠落も拒否）。
 * 2. Sec-Fetch-Site が存在し 'same-origin' 以外の場合は 403。
 * 3. JSON ボディ API は Content-Type: application/json を要求。
 */
export const csrfMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  if (!STATE_CHANGING_METHODS.has(c.req.method.toUpperCase())) {
    await next();
    return;
  }

  const expectedOrigin = normalizeOrigin(c.env.APP_ORIGIN);
  if (!expectedOrigin) {
    return apiError(c, 500, 'INTERNAL_ERROR', 'APP_ORIGIN が設定されていません');
  }

  const originHeader = normalizeOrigin(c.req.header('Origin'));
  const refererOrigin = normalizeOrigin(c.req.header('Referer'));
  const requestOrigin = originHeader ?? refererOrigin;

  if (!requestOrigin || requestOrigin !== expectedOrigin) {
    return apiError(c, 403, 'CSRF', '不正なリクエスト元です');
  }

  const fetchSite = c.req.header('Sec-Fetch-Site');
  if (fetchSite && fetchSite.toLowerCase() !== 'same-origin') {
    return apiError(c, 403, 'CSRF', '不正なリクエスト元です');
  }

  const method = c.req.method.toUpperCase();
  if ((method === 'POST' || method === 'PUT' || method === 'PATCH') &&
      !OPTIONAL_BODY_PATHS.has(c.req.path)) {
    const contentType = c.req.header('Content-Type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return apiError(c, 400, 'BAD_REQUEST', 'Content-Type は application/json を指定してください');
    }
  }

  await next();
});
