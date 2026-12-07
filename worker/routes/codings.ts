import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../appTypes';
import { apiError } from '../lib/errors';
import { getAuthUser, requireAuth } from '../middleware/roles';

const createCodingSchema = z.object({
  item_id: z.string().min(1),
  code_id: z.string().min(1),
  memo: z.string().max(5000).default(''),
});

const updateMemoSchema = z.object({
  memo: z.string().max(5000),
});

export const codingRoutes = new Hono<AppEnv>();

codingRoutes.use('*', requireAuth);

codingRoutes.post('/', async (c) => {
  const user = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = createCodingSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'コーディングの入力内容が不正です');
  }

  const { item_id: itemId, code_id: codeId, memo } = parsed.data;

  const [itemRow, codeRow] = await Promise.all([
    c.env.DB.prepare('SELECT id FROM scraped_items WHERE id = ?1 AND user_id = ?2')
      .bind(itemId, user.id)
      .first<{ id: string }>(),
    c.env.DB.prepare(
      'SELECT id, user_id, name, color_hex, description, created_at FROM qualitative_codes WHERE id = ?1 AND user_id = ?2',
    )
      .bind(codeId, user.id)
      .first<{
        id: string;
        user_id: string;
        name: string;
        color_hex: string;
        description: string;
        created_at: string;
      }>(),
  ]);

  if (!itemRow || !codeRow) {
    return apiError(c, 404, 'NOT_FOUND', '対象のアイテムまたはコードが見つかりません');
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  try {
    await c.env.DB.prepare(
      `INSERT INTO item_codings (id, item_id, code_id, user_id, memo, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
      .bind(id, itemId, codeId, user.id, memo, nowIso)
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return apiError(c, 409, 'CONFLICT', 'このコードは既に付与されています');
    }
    throw err;
  }

  return c.json(
    {
      coding: {
        id,
        item_id: itemId,
        code_id: codeId,
        user_id: user.id,
        memo,
        created_at: nowIso,
        code: codeRow,
      },
    },
    201,
  );
});

codingRoutes.patch('/:id', async (c) => {
  const user = getAuthUser(c);
  const id = c.req.param('id');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = updateMemoSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'メモの形式が不正です');
  }

  const res = await c.env.DB.prepare(
    'UPDATE item_codings SET memo = ?1 WHERE id = ?2 AND user_id = ?3',
  )
    .bind(parsed.data.memo, id, user.id)
    .run();

  if (res.meta.changes === 0) {
    return apiError(c, 404, 'NOT_FOUND', 'コーディングが見つかりません');
  }
  return c.json({ ok: true });
});

codingRoutes.delete('/:id', async (c) => {
  const user = getAuthUser(c);
  const id = c.req.param('id');

  const res = await c.env.DB.prepare(
    'DELETE FROM item_codings WHERE id = ?1 AND user_id = ?2',
  )
    .bind(id, user.id)
    .run();

  if (res.meta.changes === 0) {
    return apiError(c, 404, 'NOT_FOUND', 'コーディングが見つかりません');
  }
  return c.json({ ok: true });
});
