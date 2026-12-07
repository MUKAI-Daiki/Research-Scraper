import { Hono } from 'hono';
import type { AppEnv } from './appTypes';
import { apiError } from './lib/errors';
import { csrfMiddleware } from './middleware/csrf';
import { securityHeadersMiddleware } from './middleware/headers';
import { sessionMiddleware } from './middleware/session';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { codeRoutes } from './routes/codes';
import { codingRoutes } from './routes/codings';
import { scatRoutes } from './routes/scat';
import { searchRoutes } from './routes/searches';
import { cleanupExpiredRecords, runXComplianceSync } from './services/xCompliance';

const app = new Hono<AppEnv>();

app.use('/api/*', securityHeadersMiddleware);
app.use('/api/*', csrfMiddleware);
app.use('/api/*', sessionMiddleware);

app.route('/api/auth', authRoutes);
app.route('/api/searches', searchRoutes);
app.route('/api/codes', codeRoutes);
app.route('/api/codings', codingRoutes);
app.route('/api/scat', scatRoutes);
app.route('/api/admin', adminRoutes);

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) {
    return apiError(c, 404, 'NOT_FOUND', 'エンドポイントが見つかりません');
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: 'Unhandled worker error',
      path: c.req.path,
      method: c.req.method,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return apiError(c, 500, 'INTERNAL_ERROR', 'サーバーエラーが発生しました');
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        try {
          const summary = await runXComplianceSync(env.DB, env);
          await cleanupExpiredRecords(env.DB);
          console.log(JSON.stringify({ message: 'Scheduled maintenance completed', summary }));
        } catch (err) {
          console.error(
            JSON.stringify({
              message: 'Scheduled maintenance failed',
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
