import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../appTypes';
import { apiError } from '../lib/errors';
import { getAuthUser, requireAuth } from '../middleware/roles';

const createCodeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  color_hex: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6B7280'),
  description: z.string().trim().max(500).default(''),
});

export const codeRoutes = new Hono<AppEnv>();

codeRoutes.use('*', requireAuth);

codeRoutes.get('/', async (c) => {
  const user = getAuthUser(c);
  const res = await c.env.DB.prepare(
    `SELECT id, user_id, name, color_hex, description, created_at
     FROM qualitative_codes
     WHERE user_id = ?1
     ORDER BY created_at ASC`,
  )
    .bind(user.id)
    .all();

  return c.json({ codes: res.results ?? [] });
});

codeRoutes.post('/', async (c) => {
  const user = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = createCodeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'コードの入力内容が不正です');
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO qualitative_codes (id, user_id, name, color_hex, description, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(id, user.id, parsed.data.name, parsed.data.color_hex, parsed.data.description, nowIso)
    .run();

  return c.json(
    {
      code: {
        id,
        user_id: user.id,
        name: parsed.data.name,
        color_hex: parsed.data.color_hex,
        description: parsed.data.description,
        created_at: nowIso,
      },
    },
    201,
  );
});

codeRoutes.delete('/:id', async (c) => {
  const user = getAuthUser(c);
  const id = c.req.param('id');

  const res = await c.env.DB.prepare(
    'DELETE FROM qualitative_codes WHERE id = ?1 AND user_id = ?2',
  )
    .bind(id, user.id)
    .run();

  if (res.meta.changes === 0) {
    return apiError(c, 404, 'NOT_FOUND', 'コードが見つかりません');
  }
  return c.json({ ok: true });
});
