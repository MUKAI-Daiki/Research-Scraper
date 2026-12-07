import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../appTypes';
import { isHttpsOrigin } from '../lib/cookies';

/**
 * 共有 PC（演習室など）でのブラウザキャッシュ残存防止および HTTP セキュリティヘッダ付与。
 */
export const securityHeadersMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (c.env.APP_ORIGIN && isHttpsOrigin(c.env.APP_ORIGIN)) {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
});
