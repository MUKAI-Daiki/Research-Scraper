import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../appTypes';
import { batchInChunks, chunkArray } from '../lib/db';
import { apiError } from '../lib/errors';
import { getAuthUser, requireAdmin } from '../middleware/roles';
import { runXComplianceSync } from '../services/xCompliance';
import {
  loadScatSetDetail,
  type ScatCommentRow,
  type ScatSegmentRow,
  type ScatSetRow,
} from './scat';

const addLabelSchema = z.object({
  item_id: z.string().min(1),
  label_name: z.string().trim().min(1).max(100),
  color_hex: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#F59E0B'),
});

const addCommentSchema = z.object({
  item_id: z.string().min(1),
  comment_text: z.string().trim().min(1).max(2000),
});

const syncComplianceSchema = z.object({
  tweet_ids: z.array(z.string().regex(/^\d+$/)).max(1000).optional(),
});

const shareByLabelSchema = z.object({
  label_name: z.string().trim().min(1).max(100),
  target_user_id: z.string().min(1),
});

const shareScatSetSchema = z.object({
  source_set_id: z.string().min(1),
  target_user_id: z.string().min(1),
  title_override: z.string().trim().max(120).optional(),
  include_comments: z.boolean().default(true),
});

const appendScatSegmentsSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('label'),
    label_name: z.string().trim().min(1).max(100),
    item_ids: z.array(z.string().min(1)).max(200).optional(),
    include_item_comments: z.boolean().default(true),
    copy_coding_from_set_id: z.string().min(1).optional(),
  }),
  z.object({
    mode: z.literal('scat_set'),
    source_set_id: z.string().min(1),
    segment_ids: z.array(z.string().min(1)).max(200).optional(),
    include_comments: z.boolean().default(true),
  }),
  z.object({
    mode: z.literal('manual'),
    source_label: z.string().trim().max(200).default('教員追加'),
    source_title: z.string().trim().max(300).default(''),
    source_author: z.string().trim().max(200).default(''),
    text_content: z.string().trim().min(1).max(20000),
    step1_notable_words: z.string().max(5000).default(''),
    step2_paraphrase: z.string().max(5000).default(''),
    step3_external_concept: z.string().max(5000).default(''),
    step4_theme: z.string().max(5000).default(''),
    questions_issues: z.string().max(5000).default(''),
  }),
]);

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use('*', requireAdmin);

adminRoutes.get('/users', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT id, email, display_name, avatar_url, role, created_at
     FROM profiles
     ORDER BY created_at DESC`,
  ).all();

  return c.json({ users: res.results ?? [] });
});

adminRoutes.get('/usage', async (c) => {
  const [summaryRes, dailyRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT api_type, COUNT(*) AS total_calls,
              COALESCE(SUM(result_count), 0) AS total_results, MAX(created_at) AS last_used
       FROM api_usage_logs
       GROUP BY api_type`,
    ).all(),
    c.env.DB.prepare(
      `SELECT substr(datetime(created_at, '+9 hours'), 1, 10) AS day, api_type,
              COUNT(*) AS calls, COALESCE(SUM(result_count), 0) AS results
       FROM api_usage_logs
       GROUP BY substr(datetime(created_at, '+9 hours'), 1, 10), api_type
       ORDER BY day DESC, api_type ASC
       LIMIT 30`,
    ).all(),
  ]);

  return c.json({
    summary: summaryRes.results ?? [],
    daily: dailyRes.results ?? [],
  });
});

adminRoutes.get('/users/:userId/overview', async (c) => {
  const userId = c.req.param('userId');

  const [searchesRes, codesRes, codingsRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, query_and, query_or, query_not, selected_sources, total_results, created_at
       FROM searches
       WHERE user_id = ?1
       ORDER BY created_at DESC`,
    )
      .bind(userId)
      .all<{
        id: string;
        query_and: string;
        query_or: string;
        query_not: string;
        selected_sources: string;
        total_results: number;
        created_at: string;
      }>(),
    c.env.DB.prepare(
      `SELECT id, name, color_hex, description, created_at
       FROM qualitative_codes
       WHERE user_id = ?1
       ORDER BY created_at ASC`,
    )
      .bind(userId)
      .all(),
    c.env.DB.prepare(
      `SELECT ic.id, ic.item_id, ic.code_id, ic.memo,
              qc.name AS code_name, qc.color_hex AS code_color_hex,
              si.title AS item_title, si.content AS item_content
       FROM item_codings ic
       LEFT JOIN qualitative_codes qc ON qc.id = ic.code_id
       LEFT JOIN scraped_items si ON si.id = ic.item_id
       WHERE ic.user_id = ?1
       ORDER BY ic.created_at DESC`,
    )
      .bind(userId)
      .all<{
        id: string;
        item_id: string;
        code_id: string;
        memo: string;
        code_name: string | null;
        code_color_hex: string | null;
        item_title: string | null;
        item_content: string | null;
      }>(),
  ]);

  const searches = (searchesRes.results ?? []).map((s) => ({
    id: s.id,
    query_and: parseJsonArray(s.query_and),
    query_or: parseJsonArray(s.query_or),
    query_not: parseJsonArray(s.query_not),
    selected_sources: parseJsonArray(s.selected_sources),
    total_results: s.total_results,
    created_at: s.created_at,
  }));

  const codings = (codingsRes.results ?? []).map((r) => ({
    id: r.id,
    item_id: r.item_id,
    code_id: r.code_id,
    memo: r.memo,
    code: r.code_name ? { name: r.code_name, color_hex: r.code_color_hex ?? '#6B7280' } : null,
    item: r.item_content !== null ? { title: r.item_title ?? '', content: r.item_content } : null,
  }));

  return c.json({
    searches,
    codes: codesRes.results ?? [],
    codings,
  });
});

adminRoutes.get('/users/:userId/searches/:searchId/items', async (c) => {
  const userId = c.req.param('userId');
  const searchId = c.req.param('searchId');

  const itemsRes = await c.env.DB.prepare(
    `SELECT id, search_id, source_type, title, content, url, author_name,
            published_at, created_at, raw_metadata
     FROM scraped_items
     WHERE search_id = ?1 AND user_id = ?2
     ORDER BY created_at ASC`,
  )
    .bind(searchId, userId)
    .all<{
      id: string;
      search_id: string;
      source_type: string;
      title: string;
      content: string;
      url: string;
      author_name: string;
      published_at: string | null;
      created_at: string;
      raw_metadata: string;
    }>();

  const items = (itemsRes.results ?? []).map((r) => ({
    ...r,
    raw_metadata: parseJsonObject(r.raw_metadata),
  }));

  const [labelsRes, commentsRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT al.id, al.item_id, al.label_name, al.color_hex
       FROM admin_labels al
       INNER JOIN scraped_items si ON si.id = al.item_id
       WHERE si.search_id = ?1 AND si.user_id = ?2`,
    )
      .bind(searchId, userId)
      .all(),
    c.env.DB.prepare(
      `SELECT ac.id, ac.item_id, ac.comment_text, ac.created_at
       FROM admin_comments ac
       INNER JOIN scraped_items si ON si.id = ac.item_id
       WHERE si.search_id = ?1 AND si.user_id = ?2
       ORDER BY ac.created_at ASC`,
    )
      .bind(searchId, userId)
      .all(),
  ]);

  return c.json({
    items,
    adminLabels: labelsRes.results ?? [],
    adminComments: commentsRes.results ?? [],
  });
});

adminRoutes.post('/labels', async (c) => {
  const admin = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = addLabelSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'ラベルの入力内容が不正です');
  }

  const itemExists = await c.env.DB.prepare('SELECT id FROM scraped_items WHERE id = ?1')
    .bind(parsed.data.item_id)
    .first<{ id: string }>();
  if (!itemExists) {
    return apiError(c, 404, 'NOT_FOUND', '対象のアイテムが見つかりません');
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO admin_labels (id, item_id, admin_user_id, label_name, color_hex, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(id, parsed.data.item_id, admin.id, parsed.data.label_name, parsed.data.color_hex, nowIso)
    .run();

  return c.json(
    {
      label: {
        id,
        item_id: parsed.data.item_id,
        label_name: parsed.data.label_name,
        color_hex: parsed.data.color_hex,
      },
    },
    201,
  );
});

adminRoutes.delete('/labels/:id', async (c) => {
  const admin = getAuthUser(c);
  const id = c.req.param('id');

  const res = await c.env.DB.prepare(
    'DELETE FROM admin_labels WHERE id = ?1 AND admin_user_id = ?2',
  )
    .bind(id, admin.id)
    .run();

  if (res.meta.changes === 0) {
    return apiError(c, 404, 'NOT_FOUND', 'ラベルが見つかりません（または削除権限がありません）');
  }
  return c.json({ ok: true });
});

adminRoutes.post('/comments', async (c) => {
  const admin = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = addCommentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'コメントの入力内容が不正です');
  }

  const itemExists = await c.env.DB.prepare('SELECT id FROM scraped_items WHERE id = ?1')
    .bind(parsed.data.item_id)
    .first<{ id: string }>();
  if (!itemExists) {
    return apiError(c, 404, 'NOT_FOUND', '対象のアイテムが見つかりません');
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO admin_comments (id, item_id, admin_user_id, comment_text, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5)`,
  )
    .bind(id, parsed.data.item_id, admin.id, parsed.data.comment_text, nowIso)
    .run();

  return c.json(
    {
      comment: {
        id,
        item_id: parsed.data.item_id,
        comment_text: parsed.data.comment_text,
        created_at: nowIso,
      },
    },
    201,
  );
});

adminRoutes.delete('/comments/:id', async (c) => {
  const admin = getAuthUser(c);
  const id = c.req.param('id');

  const res = await c.env.DB.prepare(
    'DELETE FROM admin_comments WHERE id = ?1 AND admin_user_id = ?2',
  )
    .bind(id, admin.id)
    .run();

  if (res.meta.changes === 0) {
    return apiError(c, 404, 'NOT_FOUND', 'コメントが見つかりません（または削除権限がありません）');
  }
  return c.json({ ok: true });
});

adminRoutes.post('/compliance/sync', async (c) => {
  let rawBody: unknown = {};
  const contentType = c.req.header('Content-Type') ?? '';
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      rawBody = await c.req.json();
    } catch {
      return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
    }
  }

  const parsed = syncComplianceSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'tweet_ids の形式が不正です');
  }

  const summary = await runXComplianceSync(c.env.DB, c.env, {
    tweetIds: parsed.data.tweet_ids,
  });

  return c.json({ summary });
});

// ── 教員ラベル一覧・ユーザー共有（スナップショットコピー） ──

adminRoutes.get('/my-labels', async (c) => {
  const admin = getAuthUser(c);

  const [labelsRes, sharesRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT al.label_name, MIN(al.color_hex) AS color_hex, COUNT(DISTINCT si.id) AS item_count
       FROM admin_labels al
       INNER JOIN scraped_items si ON si.id = al.item_id
       WHERE si.user_id = ?1
       GROUP BY al.label_name
       ORDER BY item_count DESC, al.label_name ASC`,
    )
      .bind(admin.id)
      .all<{ label_name: string; color_hex: string; item_count: number }>(),
    c.env.DB.prepare(
      `SELECT ls.id, ls.label_name, ls.to_user_id, ls.copied_search_id, ls.item_count, ls.created_at,
              ls.share_type, ls.source_set_id, ls.target_set_id,
              p.email AS to_user_email, p.display_name AS to_user_display_name
       FROM label_shares ls
       INNER JOIN profiles p ON p.id = ls.to_user_id
       WHERE ls.from_admin_id = ?1
       ORDER BY ls.created_at DESC
       LIMIT 40`,
    )
      .bind(admin.id)
      .all(),
  ]);

  return c.json({
    labels: labelsRes.results ?? [],
    shares: sharesRes.results ?? [],
  });
});

adminRoutes.post('/share-by-label', async (c) => {
  const admin = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = shareByLabelSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', '共有パラメータが不正です');
  }

  const { label_name: labelName, target_user_id: targetUserId } = parsed.data;
  if (targetUserId === admin.id) {
    return apiError(c, 400, 'BAD_REQUEST', '自分自身には共有できません');
  }

  const targetUser = await c.env.DB.prepare(
    'SELECT id, email, display_name FROM profiles WHERE id = ?1',
  )
    .bind(targetUserId)
    .first<{ id: string; email: string; display_name: string }>();

  if (!targetUser) {
    return apiError(c, 404, 'NOT_FOUND', '共有先のユーザーが見つかりません');
  }

  const itemsRes = await c.env.DB.prepare(
    `SELECT DISTINCT si.id, si.source_type, si.title, si.content, si.url, si.author_name,
            si.published_at, si.raw_metadata, si.created_at,
            si.content_removed_at, si.compliance_checked_at
     FROM scraped_items si
     INNER JOIN admin_labels al ON al.item_id = si.id
     WHERE si.user_id = ?1 AND al.label_name = ?2
     ORDER BY si.created_at ASC`,
  )
    .bind(admin.id, labelName)
    .all<{
      id: string;
      source_type: string;
      title: string;
      content: string;
      url: string;
      author_name: string;
      published_at: string | null;
      raw_metadata: string;
      created_at: string;
      content_removed_at: string | null;
      compliance_checked_at: string | null;
    }>();

  const items = itemsRes.results ?? [];
  if (items.length === 0) {
    return apiError(c, 404, 'NOT_FOUND', `ラベル「${labelName}」が付与された教員データがありません`);
  }

  const labelsByItem = new Map<string, Array<{ label_name: string; color_hex: string }>>();
  const commentsByItem = new Map<string, Array<{ comment_text: string; created_at: string }>>();

  for (const idChunk of chunkArray(items.map((i) => i.id), 80)) {
    const placeholders = idChunk.map((_, idx) => `?${idx + 1}`).join(',');
    const [labelsRes, commentsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT item_id, label_name, color_hex FROM admin_labels WHERE item_id IN (${placeholders})`,
      )
        .bind(...idChunk)
        .all<{ item_id: string; label_name: string; color_hex: string }>(),
      c.env.DB.prepare(
        `SELECT item_id, comment_text, created_at FROM admin_comments WHERE item_id IN (${placeholders}) ORDER BY created_at ASC`,
      )
        .bind(...idChunk)
        .all<{ item_id: string; comment_text: string; created_at: string }>(),
    ]);

    for (const l of labelsRes.results ?? []) {
      const list = labelsByItem.get(l.item_id) ?? [];
      list.push({ label_name: l.label_name, color_hex: l.color_hex });
      labelsByItem.set(l.item_id, list);
    }
    for (const cm of commentsRes.results ?? []) {
      const list = commentsByItem.get(cm.item_id) ?? [];
      list.push({ comment_text: cm.comment_text, created_at: cm.created_at });
      commentsByItem.set(cm.item_id, list);
    }
  }

  const nowIso = new Date().toISOString();
  const newSearchId = crypto.randomUUID();
  const shareId = crypto.randomUUID();
  const uniqueSources = [...new Set(items.map((i) => i.source_type))];

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO searches (id, user_id, query_and, query_or, query_not, selected_sources, total_results, created_at)
       VALUES (?1, ?2, ?3, '[]', '[]', ?4, ?5, ?6)`,
    ).bind(
      newSearchId,
      targetUser.id,
      JSON.stringify([`[教員共有] ${labelName}`]),
      JSON.stringify(uniqueSources),
      items.length,
      nowIso,
    ),
  ];

  let labelsCopied = 0;
  let commentsCopied = 0;

  for (const item of items) {
    const newItemId = crypto.randomUUID();
    const mergedMeta = {
      ...parseJsonObject(item.raw_metadata),
      shared_from_user_id: admin.id,
      shared_from_item_id: item.id,
      shared_label_name: labelName,
      shared_at: nowIso,
    };

    statements.push(
      c.env.DB.prepare(
        `INSERT INTO scraped_items
         (id, search_id, user_id, source_type, title, content, url, author_name, published_at,
          raw_metadata, created_at, content_removed_at, compliance_checked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
      ).bind(
        newItemId,
        newSearchId,
        targetUser.id,
        item.source_type,
        item.title,
        item.content,
        item.url,
        item.author_name,
        item.published_at,
        JSON.stringify(mergedMeta),
        nowIso,
        item.content_removed_at,
        item.compliance_checked_at,
      ),
    );

    for (const lbl of labelsByItem.get(item.id) ?? []) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO admin_labels (id, item_id, admin_user_id, label_name, color_hex, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        ).bind(crypto.randomUUID(), newItemId, admin.id, lbl.label_name, lbl.color_hex, nowIso),
      );
      labelsCopied += 1;
    }

    for (const cm of commentsByItem.get(item.id) ?? []) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO admin_comments (id, item_id, admin_user_id, comment_text, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
        ).bind(crypto.randomUUID(), newItemId, admin.id, cm.comment_text, cm.created_at || nowIso),
      );
      commentsCopied += 1;
    }
  }

  statements.push(
    c.env.DB.prepare(
      `INSERT INTO label_shares
       (id, from_admin_id, to_user_id, label_name, copied_search_id, item_count, share_type, source_set_id, target_set_id, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'search_copy', NULL, NULL, ?7)`,
    ).bind(shareId, admin.id, targetUser.id, labelName, newSearchId, items.length, nowIso),
  );

  await batchInChunks(c.env.DB, statements, 40);

  return c.json(
    {
      share: {
        id: shareId,
        label_name: labelName,
        to_user_id: targetUser.id,
        to_user_email: targetUser.email,
        to_user_display_name: targetUser.display_name,
        copied_search_id: newSearchId,
        item_count: items.length,
        labels_copied: labelsCopied,
        comments_copied: commentsCopied,
        share_type: 'search_copy' as const,
        source_set_id: null,
        target_set_id: null,
        created_at: nowIso,
      },
    },
    201,
  );
});

// ── 教員の SCAT 記述セット一覧・ラベル別候補・共有・学生セットへの差分追記 ──

adminRoutes.get('/my-scat-sets', async (c) => {
  const admin = getAuthUser(c);
  const res = await c.env.DB.prepare(
    `SELECT ss.id, ss.user_id, ss.title, ss.description, ss.research_question, ss.storyline,
            ss.linked_label_name, ss.source_set_id, ss.shared_from_admin_id, ss.shared_at,
            ss.created_at, ss.updated_at,
            (SELECT COUNT(*) FROM scat_segments seg WHERE seg.set_id = ss.id) AS segment_count,
            (SELECT COUNT(*) FROM scat_segments seg WHERE seg.set_id = ss.id
               AND (trim(seg.step1_notable_words) <> '' OR trim(seg.step2_paraphrase) <> ''
                    OR trim(seg.step3_external_concept) <> '' OR trim(seg.step4_theme) <> ''
                    OR trim(seg.questions_issues) <> '')) AS coded_count,
            (SELECT COUNT(*) FROM scat_segments seg WHERE seg.set_id = ss.id AND trim(seg.step4_theme) <> '') AS completed_count,
            (SELECT COUNT(*) FROM scat_comments sc WHERE sc.set_id = ss.id AND sc.status = 'open') AS open_comment_count
     FROM scat_sets ss
     WHERE ss.user_id = ?1
     ORDER BY ss.updated_at DESC`,
  )
    .bind(admin.id)
    .all();

  return c.json({ sets: res.results ?? [] });
});

adminRoutes.get('/my-label-items', async (c) => {
  const admin = getAuthUser(c);
  const labelName = c.req.query('label_name')?.trim();
  const excludeSetId = c.req.query('exclude_set_id')?.trim();

  if (!labelName) {
    return apiError(c, 400, 'BAD_REQUEST', 'label_name を指定してください');
  }

  const [itemsRes, existingRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT DISTINCT si.id, si.source_type, si.title, si.content, si.url, si.author_name,
              si.published_at, si.created_at,
              (SELECT COUNT(*) FROM admin_comments ac WHERE ac.item_id = si.id) AS comment_count
       FROM scraped_items si
       INNER JOIN admin_labels al ON al.item_id = si.id
       WHERE si.user_id = ?1 AND al.label_name = ?2
       ORDER BY si.created_at ASC`,
    )
      .bind(admin.id, labelName)
      .all<{
        id: string;
        source_type: string;
        title: string;
        content: string;
        url: string;
        author_name: string;
        published_at: string | null;
        created_at: string;
        comment_count: number;
      }>(),
    excludeSetId
      ? c.env.DB.prepare(
          'SELECT origin_item_id, source_item_id FROM scat_segments WHERE set_id = ?1',
        )
          .bind(excludeSetId)
          .all<{ origin_item_id: string | null; source_item_id: string | null }>()
      : Promise.resolve({ results: [] as Array<{ origin_item_id: string | null; source_item_id: string | null }> }),
  ]);

  const existingIds = new Set<string>();
  for (const r of existingRes.results ?? []) {
    if (r.origin_item_id) existingIds.add(r.origin_item_id);
    if (r.source_item_id) existingIds.add(r.source_item_id);
  }

  return c.json({
    items: (itemsRes.results ?? []).map((item) => ({
      ...item,
      already_in_set: existingIds.has(item.id),
    })),
  });
});

adminRoutes.post('/share-scat-set', async (c) => {
  const admin = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = shareScatSetSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'SCAT記述セットの共有パラメータが不正です');
  }

  const {
    source_set_id: sourceSetId,
    target_user_id: targetUserId,
    title_override: titleOverride,
    include_comments: includeComments,
  } = parsed.data;

  if (targetUserId === admin.id) {
    return apiError(c, 400, 'BAD_REQUEST', '自分自身には共有できません');
  }

  const [sourceSet, targetUser] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, user_id, title, description, research_question, storyline,
              linked_label_name, source_set_id, shared_from_admin_id, shared_at,
              created_at, updated_at
       FROM scat_sets
       WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sourceSetId, admin.id)
      .first<ScatSetRow>(),
    c.env.DB.prepare('SELECT id, email, display_name FROM profiles WHERE id = ?1')
      .bind(targetUserId)
      .first<{ id: string; email: string; display_name: string }>(),
  ]);

  if (!sourceSet) {
    return apiError(c, 404, 'NOT_FOUND', '共有元のSCAT記述セットが見つかりません');
  }
  if (!targetUser) {
    return apiError(c, 404, 'NOT_FOUND', '共有先のユーザーが見つかりません');
  }

  const detail = await loadScatSetDetail(c.env.DB, sourceSet.id);
  const sourceSegments = detail.segments;
  const sourceCommentsBySeg = new Map<string, ScatCommentRow[]>();
  for (const cm of detail.comments) {
    const list = sourceCommentsBySeg.get(cm.segment_id) ?? [];
    list.push(cm);
    sourceCommentsBySeg.set(cm.segment_id, list);
  }

  const itemCommentsByOrigin = new Map<string, Array<{ comment_text: string; created_at: string }>>();
  if (includeComments) {
    const originIds = [
      ...new Set(
        sourceSegments
          .map((s) => s.origin_item_id ?? s.source_item_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    for (const idChunk of chunkArray(originIds, 80)) {
      const placeholders = idChunk.map((_, idx) => `?${idx + 1}`).join(',');
      const res = await c.env.DB.prepare(
        `SELECT item_id, comment_text, created_at
         FROM admin_comments
         WHERE item_id IN (${placeholders})
         ORDER BY created_at ASC`,
      )
        .bind(...idChunk)
        .all<{ item_id: string; comment_text: string; created_at: string }>();

      for (const row of res.results ?? []) {
        const list = itemCommentsByOrigin.get(row.item_id) ?? [];
        list.push({ comment_text: row.comment_text, created_at: row.created_at });
        itemCommentsByOrigin.set(row.item_id, list);
      }
    }
  }

  const nowIso = new Date().toISOString();
  const newSetId = crypto.randomUUID();
  const shareId = crypto.randomUUID();
  const finalTitle = titleOverride?.trim() || sourceSet.title;

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO scat_sets
       (id, user_id, title, description, research_question, storyline,
        linked_label_name, source_set_id, shared_from_admin_id, shared_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?10)`,
    ).bind(
      newSetId,
      targetUser.id,
      finalTitle,
      sourceSet.description,
      sourceSet.research_question,
      sourceSet.storyline,
      sourceSet.linked_label_name,
      sourceSet.id,
      admin.id,
      nowIso,
    ),
  ];

  let copiedCommentsCount = 0;
  let completedCount = 0;
  const seenOriginItems = new Set<string>();

  for (let idx = 0; idx < sourceSegments.length; idx++) {
    const seg = sourceSegments[idx];
    const newSegId = crypto.randomUUID();
    const rawOriginItemId = seg.origin_item_id ?? seg.source_item_id;
    const dedupOriginItemId =
      rawOriginItemId && !seenOriginItems.has(rawOriginItemId) ? rawOriginItemId : null;
    if (dedupOriginItemId) seenOriginItems.add(dedupOriginItemId);

    if (seg.step4_theme.trim() !== '') completedCount += 1;

    statements.push(
      c.env.DB.prepare(
        `INSERT INTO scat_segments
         (id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
          segment_order, source_label, source_title, source_author, source_url, text_content,
          step1_notable_words, step2_paraphrase, step3_external_concept, step4_theme, questions_issues,
          created_at, updated_at)
         VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)`,
      ).bind(
        newSegId,
        newSetId,
        targetUser.id,
        dedupOriginItemId,
        seg.id,
        admin.id,
        idx + 1,
        seg.source_label,
        seg.source_title,
        seg.source_author,
        seg.source_url,
        seg.text_content,
        seg.step1_notable_words,
        seg.step2_paraphrase,
        seg.step3_external_concept,
        seg.step4_theme,
        seg.questions_issues,
        nowIso,
      ),
    );

    if (includeComments) {
      if (rawOriginItemId) {
        for (const ic of itemCommentsByOrigin.get(rawOriginItemId) ?? []) {
          statements.push(
            c.env.DB.prepare(
              `INSERT INTO scat_comments
               (id, segment_id, set_id, author_user_id, target_step, comment_type, comment_text, suggested_text, status, created_at)
               VALUES (?1, ?2, ?3, ?4, 'general', 'comment', ?5, '', 'open', ?6)`,
            ).bind(
              crypto.randomUUID(),
              newSegId,
              newSetId,
              admin.id,
              ic.comment_text,
              ic.created_at || nowIso,
            ),
          );
          copiedCommentsCount += 1;
        }
      }
      for (const sc of sourceCommentsBySeg.get(seg.id) ?? []) {
        statements.push(
          c.env.DB.prepare(
            `INSERT INTO scat_comments
             (id, segment_id, set_id, author_user_id, target_step, comment_type, comment_text, suggested_text, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
          ).bind(
            crypto.randomUUID(),
            newSegId,
            newSetId,
            admin.id,
            sc.target_step,
            sc.comment_type,
            sc.comment_text,
            sc.suggested_text,
            sc.status,
            sc.created_at || nowIso,
          ),
        );
        copiedCommentsCount += 1;
      }
    }
  }

  const shareLabelDisplay = sourceSet.linked_label_name || finalTitle;
  statements.push(
    c.env.DB.prepare(
      `INSERT INTO label_shares
       (id, from_admin_id, to_user_id, label_name, copied_search_id, item_count, share_type, source_set_id, target_set_id, created_at)
       VALUES (?1, ?2, ?3, ?4, NULL, ?5, 'scat_set_copy', ?6, ?7, ?8)`,
    ).bind(
      shareId,
      admin.id,
      targetUser.id,
      shareLabelDisplay,
      sourceSegments.length,
      sourceSet.id,
      newSetId,
      nowIso,
    ),
  );

  await batchInChunks(c.env.DB, statements, 40);

  return c.json(
    {
      set: {
        id: newSetId,
        user_id: targetUser.id,
        title: finalTitle,
        description: sourceSet.description,
        research_question: sourceSet.research_question,
        storyline: sourceSet.storyline,
        linked_label_name: sourceSet.linked_label_name,
        source_set_id: sourceSet.id,
        shared_from_admin_id: admin.id,
        shared_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
        segment_count: sourceSegments.length,
        completed_count: completedCount,
        open_comment_count: copiedCommentsCount,
      },
      share: {
        id: shareId,
        label_name: shareLabelDisplay,
        to_user_id: targetUser.id,
        to_user_email: targetUser.email,
        to_user_display_name: targetUser.display_name,
        copied_search_id: null,
        item_count: sourceSegments.length,
        share_type: 'scat_set_copy' as const,
        source_set_id: sourceSet.id,
        target_set_id: newSetId,
        created_at: nowIso,
      },
      copied_segments_count: sourceSegments.length,
      copied_comments_count: copiedCommentsCount,
    },
    201,
  );
});

// ── 教員によるユーザー別 SCAT 閲覧・差分追記 ──

adminRoutes.get('/users/:userId/scat-sets', async (c) => {
  const userId = c.req.param('userId');
  const res = await c.env.DB.prepare(
    `SELECT ss.id, ss.user_id, ss.title, ss.description, ss.research_question, ss.storyline,
            ss.linked_label_name, ss.source_set_id, ss.shared_from_admin_id, ss.shared_at,
            ss.created_at, ss.updated_at,
            (SELECT COUNT(*) FROM scat_segments seg WHERE seg.set_id = ss.id) AS segment_count,
            (SELECT COUNT(*) FROM scat_segments seg WHERE seg.set_id = ss.id AND trim(seg.step4_theme) <> '') AS completed_count,
            (SELECT COUNT(*) FROM scat_comments sc WHERE sc.set_id = ss.id AND sc.status = 'open') AS open_comment_count
     FROM scat_sets ss
     WHERE ss.user_id = ?1
     ORDER BY ss.updated_at DESC`,
  )
    .bind(userId)
    .all();

  return c.json({ sets: res.results ?? [] });
});

adminRoutes.get('/users/:userId/scat-sets/:setId', async (c) => {
  const userId = c.req.param('userId');
  const setId = c.req.param('setId');

  const setRow = await c.env.DB.prepare(
    `SELECT id, user_id, title, description, research_question, storyline,
            linked_label_name, source_set_id, shared_from_admin_id, shared_at,
            created_at, updated_at
     FROM scat_sets
     WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(setId, userId)
    .first<ScatSetRow>();

  if (!setRow) {
    return apiError(c, 404, 'NOT_FOUND', '記述セットが見つかりません');
  }

  const detail = await loadScatSetDetail(c.env.DB, setId);
  return c.json({ set: setRow, ...detail });
});

adminRoutes.post('/users/:userId/scat-sets/:setId/append', async (c) => {
  const admin = getAuthUser(c);
  const targetUserId = c.req.param('userId');
  const targetSetId = c.req.param('setId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = appendScatSegmentsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', '記述追加の入力内容が不正です');
  }

  const [targetSet, targetUser, existingSegsRes, orderRow] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, user_id, title, description, research_question, storyline,
              linked_label_name, source_set_id, shared_from_admin_id, shared_at,
              created_at, updated_at
       FROM scat_sets
       WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(targetSetId, targetUserId)
      .first<ScatSetRow>(),
    c.env.DB.prepare('SELECT id, email, display_name FROM profiles WHERE id = ?1')
      .bind(targetUserId)
      .first<{ id: string; email: string; display_name: string }>(),
    c.env.DB.prepare(
      'SELECT origin_item_id, source_item_id, origin_segment_id FROM scat_segments WHERE set_id = ?1',
    )
      .bind(targetSetId)
      .all<{
        origin_item_id: string | null;
        source_item_id: string | null;
        origin_segment_id: string | null;
      }>(),
    c.env.DB.prepare(
      'SELECT COALESCE(MAX(segment_order), 0) AS max_order FROM scat_segments WHERE set_id = ?1',
    )
      .bind(targetSetId)
      .first<{ max_order: number }>(),
  ]);

  if (!targetSet || !targetUser) {
    return apiError(c, 404, 'NOT_FOUND', '対象の記述セットが見つかりません');
  }

  const existingOriginItems = new Set<string>();
  const existingOriginSegs = new Set<string>();
  for (const r of existingSegsRes.results ?? []) {
    if (r.origin_item_id) existingOriginItems.add(r.origin_item_id);
    if (r.source_item_id) existingOriginItems.add(r.source_item_id);
    if (r.origin_segment_id) existingOriginSegs.add(r.origin_segment_id);
  }

  let nextOrder = Number(orderRow?.max_order ?? 0) + 1;
  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  const createdSegments: ScatSegmentRow[] = [];
  let skippedCount = 0;
  let shareLabelDisplay = targetSet.linked_label_name || targetSet.title;
  let shareSourceSetId: string | null = targetSet.source_set_id;
  let nextLinkedLabel = targetSet.linked_label_name;

  const data = parsed.data;

  if (data.mode === 'label') {
    shareLabelDisplay = data.label_name;
    if (!nextLinkedLabel) nextLinkedLabel = data.label_name;

    const itemsRes = await c.env.DB.prepare(
      `SELECT DISTINCT si.id, si.title, si.content, si.url, si.author_name, si.created_at
       FROM scraped_items si
       INNER JOIN admin_labels al ON al.item_id = si.id
       WHERE si.user_id = ?1 AND al.label_name = ?2
       ORDER BY si.created_at ASC`,
    )
      .bind(admin.id, data.label_name)
      .all<{
        id: string;
        title: string;
        content: string;
        url: string;
        author_name: string;
        created_at: string;
      }>();

    let candidates = itemsRes.results ?? [];
    if (data.item_ids && data.item_ids.length > 0) {
      const filterSet = new Set(data.item_ids);
      candidates = candidates.filter((item) => filterSet.has(item.id));
    }

    const toAppend = candidates.filter((item) => {
      if (existingOriginItems.has(item.id)) {
        skippedCount += 1;
        return false;
      }
      existingOriginItems.add(item.id);
      return true;
    });

    // 紐付く教員SCATセットがあれば、対象アイテムの初期コーディングも引き継ぐ
    const codingLookupSetId = data.copy_coding_from_set_id ?? targetSet.source_set_id;
    const codingByOrigin = new Map<string, ScatSegmentRow>();
    if (codingLookupSetId && toAppend.length > 0) {
      const adminSegsRes = await c.env.DB.prepare(
        `SELECT id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
                segment_order, source_label, source_title, source_author, source_url, text_content,
                step1_notable_words, step2_paraphrase, step3_external_concept,
                step4_theme, questions_issues, created_at, updated_at
         FROM scat_segments
         WHERE set_id = ?1 AND user_id = ?2`,
      )
        .bind(codingLookupSetId, admin.id)
        .all<ScatSegmentRow>();

      for (const s of adminSegsRes.results ?? []) {
        const key = s.origin_item_id ?? s.source_item_id;
        if (key) codingByOrigin.set(key, s);
      }
    }

    const commentsByItem = new Map<string, Array<{ comment_text: string; created_at: string }>>();
    if (data.include_item_comments && toAppend.length > 0) {
      for (const idChunk of chunkArray(toAppend.map((i) => i.id), 80)) {
        const placeholders = idChunk.map((_, idx) => `?${idx + 1}`).join(',');
        const cmRes = await c.env.DB.prepare(
          `SELECT item_id, comment_text, created_at
           FROM admin_comments
           WHERE item_id IN (${placeholders})
           ORDER BY created_at ASC`,
        )
          .bind(...idChunk)
          .all<{ item_id: string; comment_text: string; created_at: string }>();

        for (const cm of cmRes.results ?? []) {
          const list = commentsByItem.get(cm.item_id) ?? [];
          list.push({ comment_text: cm.comment_text, created_at: cm.created_at });
          commentsByItem.set(cm.item_id, list);
        }
      }
    }

    for (const item of toAppend) {
      const segId = crypto.randomUUID();
      const order = nextOrder++;
      const preCoded = codingByOrigin.get(item.id);
      const originSegId =
        preCoded && !existingOriginSegs.has(preCoded.id) ? preCoded.id : null;
      if (originSegId) existingOriginSegs.add(originSegId);

      const newSeg: ScatSegmentRow = {
        id: segId,
        set_id: targetSetId,
        user_id: targetUserId,
        source_item_id: null,
        origin_item_id: item.id,
        origin_segment_id: originSegId,
        added_by_user_id: admin.id,
        segment_order: order,
        source_label: `ラベル: ${data.label_name}`,
        source_title: item.title,
        source_author: item.author_name,
        source_url: item.url,
        text_content: item.content,
        step1_notable_words: preCoded?.step1_notable_words ?? '',
        step2_paraphrase: preCoded?.step2_paraphrase ?? '',
        step3_external_concept: preCoded?.step3_external_concept ?? '',
        step4_theme: preCoded?.step4_theme ?? '',
        questions_issues: preCoded?.questions_issues ?? '',
        created_at: nowIso,
        updated_at: nowIso,
      };

      statements.push(
        c.env.DB.prepare(
          `INSERT INTO scat_segments
           (id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
            segment_order, source_label, source_title, source_author, source_url, text_content,
            step1_notable_words, step2_paraphrase, step3_external_concept, step4_theme, questions_issues,
            created_at, updated_at)
           VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)`,
        ).bind(
          newSeg.id,
          newSeg.set_id,
          newSeg.user_id,
          newSeg.origin_item_id,
          newSeg.origin_segment_id,
          newSeg.added_by_user_id,
          newSeg.segment_order,
          newSeg.source_label,
          newSeg.source_title,
          newSeg.source_author,
          newSeg.source_url,
          newSeg.text_content,
          newSeg.step1_notable_words,
          newSeg.step2_paraphrase,
          newSeg.step3_external_concept,
          newSeg.step4_theme,
          newSeg.questions_issues,
          nowIso,
        ),
      );

      for (const cm of commentsByItem.get(item.id) ?? []) {
        statements.push(
          c.env.DB.prepare(
            `INSERT INTO scat_comments
             (id, segment_id, set_id, author_user_id, target_step, comment_type, comment_text, suggested_text, status, created_at)
             VALUES (?1, ?2, ?3, ?4, 'general', 'comment', ?5, '', 'open', ?6)`,
          ).bind(
            crypto.randomUUID(),
            segId,
            targetSetId,
            admin.id,
            cm.comment_text,
            cm.created_at || nowIso,
          ),
        );
      }

      createdSegments.push(newSeg);
    }
  } else if (data.mode === 'scat_set') {
    const sourceSet = await c.env.DB.prepare(
      `SELECT id, user_id, title, linked_label_name
       FROM scat_sets
       WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(data.source_set_id, admin.id)
      .first<{ id: string; user_id: string; title: string; linked_label_name: string }>();

    if (!sourceSet) {
      return apiError(c, 404, 'NOT_FOUND', '参照元の教員SCAT記述セットが見つかりません');
    }

    shareSourceSetId = sourceSet.id;
    shareLabelDisplay = sourceSet.linked_label_name || sourceSet.title;
    if (!nextLinkedLabel && sourceSet.linked_label_name) {
      nextLinkedLabel = sourceSet.linked_label_name;
    }

    const detail = await loadScatSetDetail(c.env.DB, sourceSet.id);
    let sourceSegs = detail.segments;
    if (data.segment_ids && data.segment_ids.length > 0) {
      const filterSet = new Set(data.segment_ids);
      sourceSegs = sourceSegs.filter((s) => filterSet.has(s.id));
    }

    const sourceCommentsBySeg = new Map<string, ScatCommentRow[]>();
    if (data.include_comments) {
      for (const cm of detail.comments) {
        const list = sourceCommentsBySeg.get(cm.segment_id) ?? [];
        list.push(cm);
        sourceCommentsBySeg.set(cm.segment_id, list);
      }
    }

    for (const seg of sourceSegs) {
      const rawOriginItemId = seg.origin_item_id ?? seg.source_item_id;
      if (
        existingOriginSegs.has(seg.id) ||
        (rawOriginItemId && existingOriginItems.has(rawOriginItemId))
      ) {
        skippedCount += 1;
        continue;
      }

      existingOriginSegs.add(seg.id);
      if (rawOriginItemId) existingOriginItems.add(rawOriginItemId);

      const newSegId = crypto.randomUUID();
      const order = nextOrder++;
      const newSeg: ScatSegmentRow = {
        id: newSegId,
        set_id: targetSetId,
        user_id: targetUserId,
        source_item_id: null,
        origin_item_id: rawOriginItemId,
        origin_segment_id: seg.id,
        added_by_user_id: admin.id,
        segment_order: order,
        source_label: seg.source_label,
        source_title: seg.source_title,
        source_author: seg.source_author,
        source_url: seg.source_url,
        text_content: seg.text_content,
        step1_notable_words: seg.step1_notable_words,
        step2_paraphrase: seg.step2_paraphrase,
        step3_external_concept: seg.step3_external_concept,
        step4_theme: seg.step4_theme,
        questions_issues: seg.questions_issues,
        created_at: nowIso,
        updated_at: nowIso,
      };

      statements.push(
        c.env.DB.prepare(
          `INSERT INTO scat_segments
           (id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
            segment_order, source_label, source_title, source_author, source_url, text_content,
            step1_notable_words, step2_paraphrase, step3_external_concept, step4_theme, questions_issues,
            created_at, updated_at)
           VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)`,
        ).bind(
          newSeg.id,
          newSeg.set_id,
          newSeg.user_id,
          newSeg.origin_item_id,
          newSeg.origin_segment_id,
          newSeg.added_by_user_id,
          newSeg.segment_order,
          newSeg.source_label,
          newSeg.source_title,
          newSeg.source_author,
          newSeg.source_url,
          newSeg.text_content,
          newSeg.step1_notable_words,
          newSeg.step2_paraphrase,
          newSeg.step3_external_concept,
          newSeg.step4_theme,
          newSeg.questions_issues,
          nowIso,
        ),
      );

      for (const sc of sourceCommentsBySeg.get(seg.id) ?? []) {
        statements.push(
          c.env.DB.prepare(
            `INSERT INTO scat_comments
             (id, segment_id, set_id, author_user_id, target_step, comment_type, comment_text, suggested_text, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
          ).bind(
            crypto.randomUUID(),
            newSegId,
            targetSetId,
            admin.id,
            sc.target_step,
            sc.comment_type,
            sc.comment_text,
            sc.suggested_text,
            sc.status,
            sc.created_at || nowIso,
          ),
        );
      }

      createdSegments.push(newSeg);
    }
  } else {
    // mode === 'manual'
    const newSegId = crypto.randomUUID();
    const order = nextOrder++;
    const newSeg: ScatSegmentRow = {
      id: newSegId,
      set_id: targetSetId,
      user_id: targetUserId,
      source_item_id: null,
      origin_item_id: null,
      origin_segment_id: null,
      added_by_user_id: admin.id,
      segment_order: order,
      source_label: data.source_label || '教員追加',
      source_title: data.source_title,
      source_author: data.source_author,
      source_url: '',
      text_content: data.text_content,
      step1_notable_words: data.step1_notable_words,
      step2_paraphrase: data.step2_paraphrase,
      step3_external_concept: data.step3_external_concept,
      step4_theme: data.step4_theme,
      questions_issues: data.questions_issues,
      created_at: nowIso,
      updated_at: nowIso,
    };

    statements.push(
      c.env.DB.prepare(
        `INSERT INTO scat_segments
         (id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
          segment_order, source_label, source_title, source_author, source_url, text_content,
          step1_notable_words, step2_paraphrase, step3_external_concept, step4_theme, questions_issues,
          created_at, updated_at)
         VALUES (?1, ?2, ?3, NULL, NULL, NULL, ?4, ?5, ?6, ?7, ?8, '', ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)`,
      ).bind(
        newSeg.id,
        newSeg.set_id,
        newSeg.user_id,
        newSeg.added_by_user_id,
        newSeg.segment_order,
        newSeg.source_label,
        newSeg.source_title,
        newSeg.source_author,
        newSeg.text_content,
        newSeg.step1_notable_words,
        newSeg.step2_paraphrase,
        newSeg.step3_external_concept,
        newSeg.step4_theme,
        newSeg.questions_issues,
        nowIso,
      ),
    );
    createdSegments.push(newSeg);
  }

  let shareRecord: Record<string, unknown> | null = null;
  if (createdSegments.length > 0) {
    const shareId = crypto.randomUUID();
    statements.push(
      c.env.DB.prepare(
        'UPDATE scat_sets SET linked_label_name = ?1, updated_at = ?2 WHERE id = ?3',
      ).bind(nextLinkedLabel, nowIso, targetSetId),
      c.env.DB.prepare(
        `INSERT INTO label_shares
         (id, from_admin_id, to_user_id, label_name, copied_search_id, item_count, share_type, source_set_id, target_set_id, created_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, 'scat_set_append', ?6, ?7, ?8)`,
      ).bind(
        shareId,
        admin.id,
        targetUser.id,
        shareLabelDisplay,
        createdSegments.length,
        shareSourceSetId,
        targetSetId,
        nowIso,
      ),
    );
    await batchInChunks(c.env.DB, statements, 40);

    shareRecord = {
      id: shareId,
      label_name: shareLabelDisplay,
      to_user_id: targetUser.id,
      to_user_email: targetUser.email,
      to_user_display_name: targetUser.display_name,
      copied_search_id: null,
      item_count: createdSegments.length,
      share_type: 'scat_set_append' as const,
      source_set_id: shareSourceSetId,
      target_set_id: targetSetId,
      created_at: nowIso,
    };
  }

  return c.json(
    {
      segments: createdSegments,
      skipped_count: skippedCount,
      share: shareRecord,
    },
    201,
  );
});
