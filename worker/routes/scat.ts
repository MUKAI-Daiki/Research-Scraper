import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../appTypes';
import { batchInChunks, chunkArray } from '../lib/db';
import { apiError } from '../lib/errors';
import { getAuthUser, requireAdmin, requireAuth } from '../middleware/roles';
import {
  generateScatPrototype,
  MissingGeminiApiKeyError,
} from '../services/geminiScat';

const createSetSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  research_question: z.string().trim().max(2000).default(''),
  linked_label_name: z.string().trim().max(100).default(''),
});

const updateSetSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  research_question: z.string().trim().max(2000).optional(),
  storyline: z.string().max(20000).optional(),
  linked_label_name: z.string().trim().max(100).optional(),
});

const importItemsSchema = z.object({
  item_ids: z.array(z.string().min(1)).min(1).max(200),
  source_label: z.string().trim().max(200).default(''),
  linked_label_name: z.string().trim().max(100).optional(),
});

const createSegmentSchema = z.object({
  source_label: z.string().trim().max(200).default(''),
  source_title: z.string().trim().max(300).default(''),
  source_author: z.string().trim().max(200).default(''),
  text_content: z.string().trim().min(1).max(20000),
});

const updateSegmentSchema = z.object({
  text_content: z.string().trim().min(1).max(20000).optional(),
  source_title: z.string().trim().max(300).optional(),
  source_label: z.string().trim().max(200).optional(),
  step1_notable_words: z.string().max(5000).optional(),
  step2_paraphrase: z.string().max(5000).optional(),
  step3_external_concept: z.string().max(5000).optional(),
  step4_theme: z.string().max(5000).optional(),
  questions_issues: z.string().max(5000).optional(),
});

const commentTargetSchema = z.enum(['general', 'step1', 'step2', 'step3', 'step4', 'questions']);

const createCommentSchema = z.object({
  target_step: commentTargetSchema.default('general'),
  comment_type: z.enum(['comment', 'suggestion']).default('comment'),
  comment_text: z.string().trim().min(1).max(3000),
  suggested_text: z.string().max(5000).default(''),
});

const updateCommentSchema = z.object({
  status: z.enum(['open', 'resolved', 'applied']),
  apply_to_segment: z.boolean().optional(),
});

const aiPrototypeSchema = z.object({
  segment_id: z.string().min(1),
  target_step: z.enum(['step1', 'step2', 'step3', 'step4', 'questions', 'all']),
  text_content: z.string().max(20000).optional(),
  step1_notable_words: z.string().max(5000).optional(),
  step2_paraphrase: z.string().max(5000).optional(),
  step3_external_concept: z.string().max(5000).optional(),
  step4_theme: z.string().max(5000).optional(),
  questions_issues: z.string().max(5000).optional(),
  research_question: z.string().max(2000).optional(),
});

const STEP_COLUMN_MAP = {
  step1: 'step1_notable_words',
  step2: 'step2_paraphrase',
  step3: 'step3_external_concept',
  step4: 'step4_theme',
  questions: 'questions_issues',
} as const;

export interface ScatSetRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  research_question: string;
  storyline: string;
  linked_label_name: string;
  source_set_id: string | null;
  shared_from_admin_id: string | null;
  shared_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScatSegmentRow {
  id: string;
  set_id: string;
  user_id: string;
  source_item_id: string | null;
  origin_item_id: string | null;
  origin_segment_id: string | null;
  added_by_user_id: string | null;
  segment_order: number;
  source_label: string;
  source_title: string;
  source_author: string;
  source_url: string;
  text_content: string;
  step1_notable_words: string;
  step2_paraphrase: string;
  step3_external_concept: string;
  step4_theme: string;
  questions_issues: string;
  created_at: string;
  updated_at: string;
}

export interface ScatCommentRow {
  id: string;
  segment_id: string;
  set_id: string;
  author_user_id: string;
  target_step: 'general' | 'step1' | 'step2' | 'step3' | 'step4' | 'questions';
  comment_type: 'comment' | 'suggestion';
  comment_text: string;
  suggested_text: string;
  status: 'open' | 'resolved' | 'applied';
  created_at: string;
  author_display_name?: string;
  author_email?: string;
  author_role?: 'admin' | 'user';
}

export async function loadScatSetDetail(db: D1Database, setId: string) {
  const [segmentsRes, commentsRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
                segment_order, source_label, source_title, source_author, source_url, text_content,
                step1_notable_words, step2_paraphrase, step3_external_concept,
                step4_theme, questions_issues, created_at, updated_at
         FROM scat_segments
         WHERE set_id = ?1
         ORDER BY segment_order ASC, created_at ASC`,
      )
      .bind(setId)
      .all<ScatSegmentRow>(),
    db
      .prepare(
        `SELECT sc.id, sc.segment_id, sc.set_id, sc.author_user_id, sc.target_step,
                sc.comment_type, sc.comment_text, sc.suggested_text, sc.status, sc.created_at,
                p.display_name AS author_display_name, p.email AS author_email, p.role AS author_role
         FROM scat_comments sc
         INNER JOIN profiles p ON p.id = sc.author_user_id
         WHERE sc.set_id = ?1
         ORDER BY sc.created_at ASC`,
      )
      .bind(setId)
      .all<ScatCommentRow>(),
  ]);

  return {
    segments: segmentsRes.results ?? [],
    comments: commentsRes.results ?? [],
  };
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const scatRoutes = new Hono<AppEnv>();

scatRoutes.use('*', requireAuth);

// ── 記述セット一覧・CRUD ──

scatRoutes.get('/sets', async (c) => {
  const user = getAuthUser(c);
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
    .bind(user.id)
    .all();

  return c.json({ sets: res.results ?? [] });
});

scatRoutes.post('/sets', async (c) => {
  const user = getAuthUser(c);
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = createSetSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', '記述セットの入力内容が不正です');
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO scat_sets
     (id, user_id, title, description, research_question, storyline, linked_label_name, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?7)`,
  )
    .bind(
      id,
      user.id,
      parsed.data.title,
      parsed.data.description,
      parsed.data.research_question,
      parsed.data.linked_label_name,
      nowIso,
    )
    .run();

  return c.json(
    {
      set: {
        id,
        user_id: user.id,
        title: parsed.data.title,
        description: parsed.data.description,
        research_question: parsed.data.research_question,
        storyline: '',
        linked_label_name: parsed.data.linked_label_name,
        source_set_id: null,
        shared_from_admin_id: null,
        shared_at: null,
        created_at: nowIso,
        updated_at: nowIso,
        segment_count: 0,
        completed_count: 0,
        open_comment_count: 0,
      },
    },
    201,
  );
});

scatRoutes.get('/sets/:setId', async (c) => {
  const user = getAuthUser(c);
  const setId = c.req.param('setId');

  const setRow = await c.env.DB.prepare(
    `SELECT id, user_id, title, description, research_question, storyline,
            linked_label_name, source_set_id, shared_from_admin_id, shared_at,
            created_at, updated_at
     FROM scat_sets
     WHERE id = ?1`,
  )
    .bind(setId)
    .first<ScatSetRow>();

  if (!setRow || (setRow.user_id !== user.id && user.role !== 'admin')) {
    return apiError(c, 404, 'NOT_FOUND', '記述セットが見つかりません');
  }

  const detail = await loadScatSetDetail(c.env.DB, setId);
  return c.json({ set: setRow, ...detail });
});

scatRoutes.patch('/sets/:setId', async (c) => {
  const user = getAuthUser(c);
  const setId = c.req.param('setId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = updateSetSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', '記述セットの更新内容が不正です');
  }

  const existing = await c.env.DB.prepare(
    `SELECT id, user_id, title, description, research_question, storyline,
            linked_label_name, source_set_id, shared_from_admin_id, shared_at,
            created_at, updated_at
     FROM scat_sets
     WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(setId, user.id)
    .first<ScatSetRow>();

  if (!existing) {
    return apiError(c, 404, 'NOT_FOUND', '記述セットが見つかりません');
  }

  const nowIso = new Date().toISOString();
  const nextTitle = parsed.data.title ?? existing.title;
  const nextDesc = parsed.data.description ?? existing.description;
  const nextRq = parsed.data.research_question ?? existing.research_question;
  const nextStoryline = parsed.data.storyline ?? existing.storyline;
  const nextLinkedLabel = parsed.data.linked_label_name ?? existing.linked_label_name;

  await c.env.DB.prepare(
    `UPDATE scat_sets
     SET title = ?1, description = ?2, research_question = ?3, storyline = ?4,
         linked_label_name = ?5, updated_at = ?6
     WHERE id = ?7 AND user_id = ?8`,
  )
    .bind(nextTitle, nextDesc, nextRq, nextStoryline, nextLinkedLabel, nowIso, setId, user.id)
    .run();

  return c.json({
    set: {
      ...existing,
      title: nextTitle,
      description: nextDesc,
      research_question: nextRq,
      storyline: nextStoryline,
      linked_label_name: nextLinkedLabel,
      updated_at: nowIso,
    },
  });
});

scatRoutes.delete('/sets/:setId', async (c) => {
  const user = getAuthUser(c);
  const setId = c.req.param('setId');

  const res = await c.env.DB.prepare(
    'DELETE FROM scat_sets WHERE id = ?1 AND user_id = ?2',
  )
    .bind(setId, user.id)
    .run();

  if (res.meta.changes === 0) {
    return apiError(c, 404, 'NOT_FOUND', '記述セットが見つかりません');
  }
  return c.json({ ok: true });
});

// ── 記述セットへの取り込み元（ラベル／スクレイピング／質的コード） ──

scatRoutes.get('/import-sources', async (c) => {
  const user = getAuthUser(c);

  const [searchesRes, labelsRes, codesRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, query_and, query_or, selected_sources, total_results, created_at
       FROM searches
       WHERE user_id = ?1
       ORDER BY created_at DESC`,
    )
      .bind(user.id)
      .all<{
        id: string;
        query_and: string;
        query_or: string;
        selected_sources: string;
        total_results: number;
        created_at: string;
      }>(),
    c.env.DB.prepare(
      `SELECT al.label_name, MIN(al.color_hex) AS color_hex, COUNT(DISTINCT si.id) AS item_count
       FROM admin_labels al
       INNER JOIN scraped_items si ON si.id = al.item_id
       WHERE si.user_id = ?1
       GROUP BY al.label_name
       ORDER BY item_count DESC, al.label_name ASC`,
    )
      .bind(user.id)
      .all<{ label_name: string; color_hex: string; item_count: number }>(),
    c.env.DB.prepare(
      `SELECT qc.id, qc.name, qc.color_hex, COUNT(DISTINCT ic.item_id) AS item_count
       FROM qualitative_codes qc
       LEFT JOIN item_codings ic ON ic.code_id = qc.id AND ic.user_id = ?1
       WHERE qc.user_id = ?1
       GROUP BY qc.id
       ORDER BY qc.created_at ASC`,
    )
      .bind(user.id)
      .all<{ id: string; name: string; color_hex: string; item_count: number }>(),
  ]);

  const searches = (searchesRes.results ?? []).map((s) => ({
    id: s.id,
    query_and: parseJsonArray(s.query_and),
    query_or: parseJsonArray(s.query_or),
    selected_sources: parseJsonArray(s.selected_sources),
    total_results: s.total_results,
    created_at: s.created_at,
  }));

  return c.json({
    searches,
    labels: labelsRes.results ?? [],
    codes: codesRes.results ?? [],
  });
});

scatRoutes.get('/import-candidates', async (c) => {
  const user = getAuthUser(c);
  const type = c.req.query('type');
  const id = c.req.query('id');
  const name = c.req.query('name');

  let itemsRes: D1Result<{
    id: string;
    search_id: string;
    source_type: string;
    title: string;
    content: string;
    url: string;
    author_name: string;
    published_at: string | null;
    created_at: string;
  }>;

  if (type === 'search' && id) {
    itemsRes = await c.env.DB.prepare(
      `SELECT id, search_id, source_type, title, content, url, author_name, published_at, created_at
       FROM scraped_items
       WHERE user_id = ?1 AND search_id = ?2
       ORDER BY created_at ASC`,
    )
      .bind(user.id, id)
      .all();
  } else if (type === 'label' && name) {
    itemsRes = await c.env.DB.prepare(
      `SELECT DISTINCT si.id, si.search_id, si.source_type, si.title, si.content,
              si.url, si.author_name, si.published_at, si.created_at
       FROM scraped_items si
       INNER JOIN admin_labels al ON al.item_id = si.id
       WHERE si.user_id = ?1 AND al.label_name = ?2
       ORDER BY si.created_at ASC`,
    )
      .bind(user.id, name)
      .all();
  } else if (type === 'code' && id) {
    itemsRes = await c.env.DB.prepare(
      `SELECT DISTINCT si.id, si.search_id, si.source_type, si.title, si.content,
              si.url, si.author_name, si.published_at, si.created_at
       FROM scraped_items si
       INNER JOIN item_codings ic ON ic.item_id = si.id
       WHERE si.user_id = ?1 AND ic.code_id = ?2
       ORDER BY si.created_at ASC`,
    )
      .bind(user.id, id)
      .all();
  } else {
    return apiError(c, 400, 'BAD_REQUEST', '取り込み元の指定が不正です');
  }

  const items = itemsRes.results ?? [];
  const labelMap = new Map<string, string[]>();

  for (const chunkIds of chunkArray(items.map((i) => i.id), 80)) {
    const placeholders = chunkIds.map((_, idx) => `?${idx + 1}`).join(',');
    const labelsRes = await c.env.DB.prepare(
      `SELECT item_id, label_name FROM admin_labels WHERE item_id IN (${placeholders})`,
    )
      .bind(...chunkIds)
      .all<{ item_id: string; label_name: string }>();

    for (const row of labelsRes.results ?? []) {
      const list = labelMap.get(row.item_id) ?? [];
      if (!list.includes(row.label_name)) list.push(row.label_name);
      labelMap.set(row.item_id, list);
    }
  }

  return c.json({
    items: items.map((item) => ({
      ...item,
      labels: labelMap.get(item.id) ?? [],
    })),
  });
});

scatRoutes.post('/sets/:setId/import', async (c) => {
  const user = getAuthUser(c);
  const setId = c.req.param('setId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = importItemsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', '取り込み対象の指定が不正です');
  }

  const setRow = await c.env.DB.prepare(
    'SELECT id, linked_label_name FROM scat_sets WHERE id = ?1 AND user_id = ?2',
  )
    .bind(setId, user.id)
    .first<{ id: string; linked_label_name: string }>();

  if (!setRow) {
    return apiError(c, 404, 'NOT_FOUND', '記述セットが見つかりません');
  }

  const existingOriginsRes = await c.env.DB.prepare(
    'SELECT origin_item_id, source_item_id FROM scat_segments WHERE set_id = ?1',
  )
    .bind(setId)
    .all<{ origin_item_id: string | null; source_item_id: string | null }>();

  const existingItemIds = new Set<string>();
  for (const r of existingOriginsRes.results ?? []) {
    if (r.origin_item_id) existingItemIds.add(r.origin_item_id);
    if (r.source_item_id) existingItemIds.add(r.source_item_id);
  }

  const uniqueIds = [...new Set(parsed.data.item_ids)];
  const itemById = new Map<
    string,
    { id: string; title: string; content: string; author_name: string; url: string }
  >();

  for (const idChunk of chunkArray(uniqueIds, 80)) {
    const placeholders = idChunk.map((_, idx) => `?${idx + 2}`).join(',');
    const res = await c.env.DB.prepare(
      `SELECT id, title, content, author_name, url
       FROM scraped_items
       WHERE user_id = ?1 AND id IN (${placeholders})`,
    )
      .bind(user.id, ...idChunk)
      .all<{ id: string; title: string; content: string; author_name: string; url: string }>();

    for (const row of res.results ?? []) {
      itemById.set(row.id, row);
    }
  }

  const matchedItems = uniqueIds
    .map((id) => itemById.get(id))
    .filter((v): v is NonNullable<typeof v> => Boolean(v));

  if (matchedItems.length === 0) {
    return apiError(c, 404, 'NOT_FOUND', '取り込み可能な記述が見つかりません');
  }

  const orderedItems = matchedItems.filter((item) => !existingItemIds.has(item.id));
  const skippedCount = matchedItems.length - orderedItems.length;

  const orderRow = await c.env.DB.prepare(
    'SELECT COALESCE(MAX(segment_order), 0) AS max_order FROM scat_segments WHERE set_id = ?1',
  )
    .bind(setId)
    .first<{ max_order: number }>();

  let nextOrder = Number(orderRow?.max_order ?? 0) + 1;
  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  const createdSegments: ScatSegmentRow[] = [];

  for (const item of orderedItems) {
    const segId = crypto.randomUUID();
    const order = nextOrder++;
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO scat_segments
         (id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
          segment_order, source_label, source_title, source_author, source_url, text_content, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?4, NULL, ?3, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)`,
      ).bind(
        segId,
        setId,
        user.id,
        item.id,
        order,
        parsed.data.source_label,
        item.title,
        item.author_name,
        item.url,
        item.content,
        nowIso,
      ),
    );
    createdSegments.push({
      id: segId,
      set_id: setId,
      user_id: user.id,
      source_item_id: item.id,
      origin_item_id: item.id,
      origin_segment_id: null,
      added_by_user_id: user.id,
      segment_order: order,
      source_label: parsed.data.source_label,
      source_title: item.title,
      source_author: item.author_name,
      source_url: item.url,
      text_content: item.content,
      step1_notable_words: '',
      step2_paraphrase: '',
      step3_external_concept: '',
      step4_theme: '',
      questions_issues: '',
      created_at: nowIso,
      updated_at: nowIso,
    });
  }

  const nextLinkedLabel =
    !setRow.linked_label_name && parsed.data.linked_label_name
      ? parsed.data.linked_label_name
      : setRow.linked_label_name;

  if (statements.length > 0 || nextLinkedLabel !== setRow.linked_label_name) {
    statements.push(
      c.env.DB.prepare(
        'UPDATE scat_sets SET linked_label_name = ?1, updated_at = ?2 WHERE id = ?3',
      ).bind(nextLinkedLabel, nowIso, setId),
    );
    await batchInChunks(c.env.DB, statements, 40);
  }

  return c.json({ segments: createdSegments, skipped_count: skippedCount }, 201);
});

// ── セグメント CRUD ──

scatRoutes.post('/sets/:setId/segments', async (c) => {
  const user = getAuthUser(c);
  const setId = c.req.param('setId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = createSegmentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'セグメントの入力内容が不正です');
  }

  const setRow = await c.env.DB.prepare(
    'SELECT id FROM scat_sets WHERE id = ?1 AND user_id = ?2',
  )
    .bind(setId, user.id)
    .first<{ id: string }>();
  if (!setRow) {
    return apiError(c, 404, 'NOT_FOUND', '記述セットが見つかりません');
  }

  const orderRow = await c.env.DB.prepare(
    'SELECT COALESCE(MAX(segment_order), 0) AS max_order FROM scat_segments WHERE set_id = ?1',
  )
    .bind(setId)
    .first<{ max_order: number }>();

  const id = crypto.randomUUID();
  const order = Number(orderRow?.max_order ?? 0) + 1;
  const nowIso = new Date().toISOString();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO scat_segments
       (id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
        segment_order, source_label, source_title, source_author, source_url, text_content, created_at, updated_at)
       VALUES (?1, ?2, ?3, NULL, NULL, NULL, ?3, ?4, ?5, ?6, ?7, '', ?8, ?9, ?9)`,
    ).bind(
      id,
      setId,
      user.id,
      order,
      parsed.data.source_label,
      parsed.data.source_title,
      parsed.data.source_author,
      parsed.data.text_content,
      nowIso,
    ),
    c.env.DB.prepare('UPDATE scat_sets SET updated_at = ?1 WHERE id = ?2').bind(nowIso, setId),
  ]);

  return c.json(
    {
      segment: {
        id,
        set_id: setId,
        user_id: user.id,
        source_item_id: null,
        origin_item_id: null,
        origin_segment_id: null,
        added_by_user_id: user.id,
        segment_order: order,
        source_label: parsed.data.source_label,
        source_title: parsed.data.source_title,
        source_author: parsed.data.source_author,
        source_url: '',
        text_content: parsed.data.text_content,
        step1_notable_words: '',
        step2_paraphrase: '',
        step3_external_concept: '',
        step4_theme: '',
        questions_issues: '',
        created_at: nowIso,
        updated_at: nowIso,
      },
    },
    201,
  );
});

scatRoutes.patch('/segments/:segmentId', async (c) => {
  const user = getAuthUser(c);
  const segmentId = c.req.param('segmentId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = updateSegmentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'セグメントの更新内容が不正です');
  }

  const existing = await c.env.DB.prepare(
    `SELECT id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
            segment_order, source_label, source_title, source_author, source_url, text_content,
            step1_notable_words, step2_paraphrase, step3_external_concept,
            step4_theme, questions_issues, created_at, updated_at
     FROM scat_segments
     WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(segmentId, user.id)
    .first<ScatSegmentRow>();

  if (!existing) {
    return apiError(c, 404, 'NOT_FOUND', 'セグメントが見つかりません');
  }

  const nowIso = new Date().toISOString();
  const next: ScatSegmentRow = {
    ...existing,
    text_content: parsed.data.text_content ?? existing.text_content,
    source_title: parsed.data.source_title ?? existing.source_title,
    source_label: parsed.data.source_label ?? existing.source_label,
    step1_notable_words: parsed.data.step1_notable_words ?? existing.step1_notable_words,
    step2_paraphrase: parsed.data.step2_paraphrase ?? existing.step2_paraphrase,
    step3_external_concept: parsed.data.step3_external_concept ?? existing.step3_external_concept,
    step4_theme: parsed.data.step4_theme ?? existing.step4_theme,
    questions_issues: parsed.data.questions_issues ?? existing.questions_issues,
    updated_at: nowIso,
  };

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE scat_segments
       SET text_content = ?1, source_title = ?2, source_label = ?3,
           step1_notable_words = ?4, step2_paraphrase = ?5,
           step3_external_concept = ?6, step4_theme = ?7,
           questions_issues = ?8, updated_at = ?9
       WHERE id = ?10 AND user_id = ?11`,
    ).bind(
      next.text_content,
      next.source_title,
      next.source_label,
      next.step1_notable_words,
      next.step2_paraphrase,
      next.step3_external_concept,
      next.step4_theme,
      next.questions_issues,
      nowIso,
      segmentId,
      user.id,
    ),
    c.env.DB.prepare('UPDATE scat_sets SET updated_at = ?1 WHERE id = ?2').bind(
      nowIso,
      existing.set_id,
    ),
  ]);

  return c.json({ segment: next });
});

scatRoutes.delete('/segments/:segmentId', async (c) => {
  const user = getAuthUser(c);
  const segmentId = c.req.param('segmentId');

  const existing = await c.env.DB.prepare(
    'SELECT id, set_id FROM scat_segments WHERE id = ?1 AND user_id = ?2',
  )
    .bind(segmentId, user.id)
    .first<{ id: string; set_id: string }>();

  if (!existing) {
    return apiError(c, 404, 'NOT_FOUND', 'セグメントが見つかりません');
  }

  const nowIso = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM scat_segments WHERE id = ?1 AND user_id = ?2').bind(
      segmentId,
      user.id,
    ),
    c.env.DB.prepare('UPDATE scat_sets SET updated_at = ?1 WHERE id = ?2').bind(
      nowIso,
      existing.set_id,
    ),
  ]);

  return c.json({ ok: true });
});

// ── 教員・ユーザー共同作業コメント・提案 ──

scatRoutes.post('/segments/:segmentId/comments', async (c) => {
  const user = getAuthUser(c);
  const segmentId = c.req.param('segmentId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = createCommentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'コメントの入力内容が不正です');
  }

  const segment = await c.env.DB.prepare(
    'SELECT id, set_id, user_id FROM scat_segments WHERE id = ?1',
  )
    .bind(segmentId)
    .first<{ id: string; set_id: string; user_id: string }>();

  if (!segment || (segment.user_id !== user.id && user.role !== 'admin')) {
    return apiError(c, 404, 'NOT_FOUND', '対象のセグメントが見つかりません');
  }

  const commentType = user.role === 'admin' ? parsed.data.comment_type : 'comment';
  const suggestedText =
    user.role === 'admin' && commentType === 'suggestion' ? parsed.data.suggested_text : '';

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO scat_comments
     (id, segment_id, set_id, author_user_id, target_step, comment_type, comment_text, suggested_text, status, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9)`,
  )
    .bind(
      id,
      segment.id,
      segment.set_id,
      user.id,
      parsed.data.target_step,
      commentType,
      parsed.data.comment_text,
      suggestedText,
      nowIso,
    )
    .run();

  return c.json(
    {
      comment: {
        id,
        segment_id: segment.id,
        set_id: segment.set_id,
        author_user_id: user.id,
        target_step: parsed.data.target_step,
        comment_type: commentType,
        comment_text: parsed.data.comment_text,
        suggested_text: suggestedText,
        status: 'open' as const,
        created_at: nowIso,
        author_display_name: user.display_name,
        author_email: user.email,
        author_role: user.role,
      },
    },
    201,
  );
});

scatRoutes.patch('/comments/:commentId', async (c) => {
  const user = getAuthUser(c);
  const commentId = c.req.param('commentId');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = updateCommentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'コメントの更新内容が不正です');
  }

  const row = await c.env.DB.prepare(
    `SELECT sc.id, sc.segment_id, sc.set_id, sc.author_user_id, sc.target_step,
            sc.comment_type, sc.comment_text, sc.suggested_text, sc.status, sc.created_at,
            seg.user_id AS segment_owner_id
     FROM scat_comments sc
     INNER JOIN scat_segments seg ON seg.id = sc.segment_id
     WHERE sc.id = ?1`,
  )
    .bind(commentId)
    .first<ScatCommentRow & { segment_owner_id: string }>();

  if (!row || (row.segment_owner_id !== user.id && user.role !== 'admin')) {
    return apiError(c, 404, 'NOT_FOUND', 'コメントが見つかりません');
  }

  const nowIso = new Date().toISOString();
  let updatedSegment: ScatSegmentRow | null = null;

  if (
    parsed.data.apply_to_segment === true &&
    row.segment_owner_id === user.id &&
    row.target_step !== 'general' &&
    row.suggested_text.trim().length > 0
  ) {
    const column = STEP_COLUMN_MAP[row.target_step];
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE scat_segments SET ${column} = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4`,
      ).bind(row.suggested_text, nowIso, row.segment_id, user.id),
      c.env.DB.prepare('UPDATE scat_sets SET updated_at = ?1 WHERE id = ?2').bind(
        nowIso,
        row.set_id,
      ),
      c.env.DB.prepare("UPDATE scat_comments SET status = 'applied' WHERE id = ?1").bind(
        commentId,
      ),
    ]);

    updatedSegment = await c.env.DB.prepare(
      `SELECT id, set_id, user_id, source_item_id, origin_item_id, origin_segment_id, added_by_user_id,
              segment_order, source_label, source_title, source_author, source_url, text_content,
              step1_notable_words, step2_paraphrase, step3_external_concept,
              step4_theme, questions_issues, created_at, updated_at
       FROM scat_segments
       WHERE id = ?1`,
    )
      .bind(row.segment_id)
      .first<ScatSegmentRow>();

    return c.json({
      comment: { ...row, status: 'applied' as const },
      updated_segment: updatedSegment,
    });
  }

  await c.env.DB.prepare('UPDATE scat_comments SET status = ?1 WHERE id = ?2')
    .bind(parsed.data.status, commentId)
    .run();

  return c.json({
    comment: { ...row, status: parsed.data.status },
    updated_segment: null,
  });
});

scatRoutes.delete('/comments/:commentId', async (c) => {
  const user = getAuthUser(c);
  const commentId = c.req.param('commentId');

  const row = await c.env.DB.prepare(
    'SELECT id, author_user_id FROM scat_comments WHERE id = ?1',
  )
    .bind(commentId)
    .first<{ id: string; author_user_id: string }>();

  if (!row || (row.author_user_id !== user.id && user.role !== 'admin')) {
    return apiError(c, 404, 'NOT_FOUND', 'コメントが見つかりません');
  }

  await c.env.DB.prepare('DELETE FROM scat_comments WHERE id = ?1').bind(commentId).run();
  return c.json({ ok: true });
});

// ── AI サポート（管理者のみ・gemini-3.5-flash-lite） ──

scatRoutes.post('/ai/prototype', requireAdmin, async (c) => {
  const admin = getAuthUser(c);

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, 400, 'BAD_REQUEST', 'リクエスト形式が不正です');
  }

  const parsed = aiPrototypeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(c, 400, 'BAD_REQUEST', 'AIプロトタイプ生成の入力内容が不正です');
  }

  const row = await c.env.DB.prepare(
    `SELECT seg.id, seg.text_content, seg.step1_notable_words, seg.step2_paraphrase,
            seg.step3_external_concept, seg.step4_theme, seg.questions_issues,
            ss.research_question
     FROM scat_segments seg
     INNER JOIN scat_sets ss ON ss.id = seg.set_id
     WHERE seg.id = ?1`,
  )
    .bind(parsed.data.segment_id)
    .first<{
      id: string;
      text_content: string;
      step1_notable_words: string;
      step2_paraphrase: string;
      step3_external_concept: string;
      step4_theme: string;
      questions_issues: string;
      research_question: string;
    }>();

  if (!row) {
    return apiError(c, 404, 'NOT_FOUND', '対象のセグメントが見つかりません');
  }

  try {
    const { model, draft } = await generateScatPrototype(c.env, {
      targetStep: parsed.data.target_step,
      researchQuestion: parsed.data.research_question ?? row.research_question,
      textContent: parsed.data.text_content ?? row.text_content,
      step1: parsed.data.step1_notable_words ?? row.step1_notable_words,
      step2: parsed.data.step2_paraphrase ?? row.step2_paraphrase,
      step3: parsed.data.step3_external_concept ?? row.step3_external_concept,
      step4: parsed.data.step4_theme ?? row.step4_theme,
      questions: parsed.data.questions_issues ?? row.questions_issues,
    });

    await c.env.DB.prepare(
      `INSERT INTO api_usage_logs (id, user_id, api_type, endpoint, result_count, created_at)
       VALUES (?1, ?2, 'gemini', ?3, 1, ?4)`,
    )
      .bind(crypto.randomUUID(), admin.id, `${model}:generateContent`, new Date().toISOString())
      .run();

    return c.json({
      model,
      target_step: parsed.data.target_step,
      draft,
    });
  } catch (err) {
    if (err instanceof MissingGeminiApiKeyError) {
      return apiError(c, 503, 'API_KEY_NOT_CONFIGURED', err.message);
    }
    console.error(
      JSON.stringify({
        message: 'SCAT AI prototype generation failed',
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return apiError(c, 502, 'UPSTREAM_ERROR', 'Gemini API でのプロトタイプ生成に失敗しました');
  }
});
