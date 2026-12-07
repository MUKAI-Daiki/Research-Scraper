import { createMiddleware } from 'hono/factory';
import type { AppEnv, UserRole } from '../appTypes';
import {
  clearSessionCookie,
  readSessionCookie,
  SESSION_REFRESH_THRESHOLD_MS,
  SESSION_TTL_SECONDS,
  writeSessionCookie,
} from '../lib/cookies';
import { sha256Hex } from '../lib/crypto';
import { getAllowedDomain, isAllowedDomainEmail } from '../lib/domain';
import { apiError } from '../lib/errors';

interface SessionProfileRow {
  token_hash: string;
  user_id: string;
  expires_at: string;
  email: string;
  display_name: string;
  avatar_url: string;
  role: UserRole;
}

/**
 * セッション Cookie を検証し、許可ドメインも毎回再検証するミドルウェア。
 */
export const sessionMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  c.set('user', null);
  c.set('sessionTokenHash', null);

  const token = readSessionCookie(c);
  if (!token) {
    await next();
    return;
  }

  const tokenHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();

  const row = await c.env.DB.prepare(
    `SELECT s.token_hash, s.user_id, s.expires_at, p.email, p.display_name, p.avatar_url, p.role
     FROM sessions s
     INNER JOIN profiles p ON p.id = s.user_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
  )
    .bind(tokenHash, nowIso)
    .first<SessionProfileRow>();

  if (!row) {
    clearSessionCookie(c);
    await next();
    return;
  }

  const allowedDomain = getAllowedDomain(c.env);
  if (!isAllowedDomainEmail(row.email, allowedDomain)) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(tokenHash).run();
    clearSessionCookie(c);
    return apiError(
      c,
      403,
      'DOMAIN_NOT_ALLOWED',
      `本サービスは @${allowedDomain} のアカウントでのみ利用できます`,
    );
  }

  // スライディングセッション延長（残存 7 日未満）
  const expiresMs = Date.parse(row.expires_at);
  if (Number.isFinite(expiresMs) && expiresMs - Date.now() < SESSION_REFRESH_THRESHOLD_MS) {
    const newExpiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    await c.env.DB.prepare('UPDATE sessions SET expires_at = ?1 WHERE token_hash = ?2')
      .bind(newExpiresAt, tokenHash)
      .run();
    writeSessionCookie(c, token);
  }

  c.set('user', {
    id: row.user_id,
    email: row.email,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    role: row.role,
  });
  c.set('sessionTokenHash', tokenHash);

  await next();
});
