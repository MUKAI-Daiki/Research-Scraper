import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class UserFacingError extends Error {}

export function apiError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Response {
  return c.json(
    {
      error: { code, message },
      ...(extra ?? {}),
    },
    status,
  );
}
