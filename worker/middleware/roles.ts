import { createMiddleware } from 'hono/factory';
import type { AppEnv, AuthUser } from '../appTypes';
import { apiError } from '../lib/errors';

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const user = c.get('user');
  if (!user) {
    return apiError(c, 401, 'UNAUTHENTICATED', 'ログインが必要です');
  }
  await next();
});

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const user = c.get('user');
  if (!user) {
    return apiError(c, 401, 'UNAUTHENTICATED', 'ログインが必要です');
  }
  if (user.role !== 'admin') {
    return apiError(c, 403, 'FORBIDDEN', '管理者権限が必要です');
  }
  await next();
});

export function getAuthUser(c: { get: (k: 'user') => AuthUser | null }): AuthUser {
  const user = c.get('user');
  if (!user) {
    throw new Error('requireAuth must run before getAuthUser');
  }
  return user;
}
