import type {
  AdminComment,
  AdminLabel,
  AdminLabelItemCandidate,
  AdminLabelSummary,
  AdminProfile,
  AdminScatSetSummary,
  AuthUser,
  DailyUsage,
  ItemCoding,
  LabelShareRecord,
  QualitativeCode,
  ScatAiDraft,
  ScatComment,
  ScatCommentTarget,
  ScatImportCandidate,
  ScatImportSources,
  ScatSegment,
  ScatSet,
  ScatSetSummary,
  ScatStepKey,
  ScrapedItem,
  Search,
  SearchQuery,
  SearchQuota,
  UsageStat,
  UserCodingSummary,
  UserSearchLimits,
} from '@/types';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errObj = json?.error as { code?: string; message?: string } | undefined;
    throw new ApiError(
      res.status,
      errObj?.code ?? 'API_ERROR',
      errObj?.message ?? '通信に失敗しました',
    );
  }

  return (json ?? {}) as T;
}

// ── 認証 ──

export async function fetchMe(): Promise<{
  user: AuthUser | null;
  limits: UserSearchLimits | null;
}> {
  return apiFetch('/api/auth/me');
}

export async function logoutApi(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' });
}

// ── 検索・収集データ ──

export interface ExecuteSearchApiResponse {
  search: Search | null;
  items: ScrapedItem[];
  quota: SearchQuota | null;
  warnings: string[];
  message?: string;
}

export async function executeSearchApi(query: SearchQuery): Promise<ExecuteSearchApiResponse> {
  return apiFetch('/api/searches/execute', {
    method: 'POST',
    body: JSON.stringify({
      query_and: query.queryAnd,
      query_or: query.queryOr,
      query_not: query.queryNot,
      selected_sources: query.selectedSources,
      limit: query.limit,
    }),
  });
}

export async function fetchSearches(): Promise<Search[]> {
  const res = await apiFetch<{ searches: Search[] }>('/api/searches');
  return res.searches;
}

export async function fetchSearchItems(searchId: string): Promise<ScrapedItem[]> {
  const res = await apiFetch<{ items: ScrapedItem[] }>(`/api/searches/${encodeURIComponent(searchId)}/items`);
  return res.items;
}

export async function fetchSearchCodings(
  searchId: string,
): Promise<(ItemCoding & { code: QualitativeCode })[]> {
  const res = await apiFetch<{ codings: (ItemCoding & { code: QualitativeCode })[] }>(
    `/api/searches/${encodeURIComponent(searchId)}/codings`,
  );
  return res.codings;
}

export async function fetchSearchFeedback(
  searchId: string,
): Promise<{ labels: AdminLabel[]; comments: AdminComment[] }> {
  return apiFetch(`/api/searches/${encodeURIComponent(searchId)}/feedback`);
}

// ── 質的コード・コーディング ──

export async function fetchCodes(): Promise<QualitativeCode[]> {
  const res = await apiFetch<{ codes: QualitativeCode[] }>('/api/codes');
  return res.codes;
}

export async function createCode(
  name: string,
  colorHex: string,
  description: string,
): Promise<QualitativeCode> {
  const res = await apiFetch<{ code: QualitativeCode }>('/api/codes', {
    method: 'POST',
    body: JSON.stringify({ name, color_hex: colorHex, description }),
  });
  return res.code;
}

export async function deleteCode(id: string): Promise<void> {
  await apiFetch(`/api/codes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function assignCoding(
  itemId: string,
  codeId: string,
): Promise<ItemCoding & { code: QualitativeCode }> {
  const res = await apiFetch<{ coding: ItemCoding & { code: QualitativeCode } }>('/api/codings', {
    method: 'POST',
    body: JSON.stringify({ item_id: itemId, code_id: codeId }),
  });
  return res.coding;
}

export async function updateCodingMemo(codingId: string, memo: string): Promise<void> {
  await apiFetch(`/api/codings/${encodeURIComponent(codingId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ memo }),
  });
}

export async function deleteCoding(codingId: string): Promise<void> {
  await apiFetch(`/api/codings/${encodeURIComponent(codingId)}`, { method: 'DELETE' });
}

// ── 教員（管理者） ──

export async function fetchAdminUsers(): Promise<AdminProfile[]> {
  const res = await apiFetch<{ users: AdminProfile[] }>('/api/admin/users');
  return res.users;
}

export async function fetchAdminUsage(): Promise<{ summary: UsageStat[]; daily: DailyUsage[] }> {
  return apiFetch('/api/admin/usage');
}

export async function fetchAdminUserOverview(userId: string): Promise<{
  searches: Omit<Search, 'user_id'>[];
  codes: Omit<QualitativeCode, 'user_id'>[];
  codings: UserCodingSummary[];
}> {
  return apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/overview`);
}

export async function fetchAdminSearchItems(
  userId: string,
  searchId: string,
): Promise<{
  items: Omit<ScrapedItem, 'user_id' | 'raw_metadata'>[];
  adminLabels: AdminLabel[];
  adminComments: AdminComment[];
}> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/searches/${encodeURIComponent(searchId)}/items`,
  );
}

export async function addAdminLabel(
  itemId: string,
  labelName: string,
  colorHex: string,
): Promise<AdminLabel> {
  const res = await apiFetch<{ label: AdminLabel }>('/api/admin/labels', {
    method: 'POST',
    body: JSON.stringify({ item_id: itemId, label_name: labelName, color_hex: colorHex }),
  });
  return res.label;
}

export async function deleteAdminLabel(labelId: string): Promise<void> {
  await apiFetch(`/api/admin/labels/${encodeURIComponent(labelId)}`, { method: 'DELETE' });
}

export async function addAdminComment(
  itemId: string,
  commentText: string,
): Promise<AdminComment> {
  const res = await apiFetch<{ comment: AdminComment }>('/api/admin/comments', {
    method: 'POST',
    body: JSON.stringify({ item_id: itemId, comment_text: commentText }),
  });
  return res.comment;
}

export async function deleteAdminComment(commentId: string): Promise<void> {
  await apiFetch(`/api/admin/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
}

export async function fetchAdminMyLabels(): Promise<{
  labels: AdminLabelSummary[];
  shares: LabelShareRecord[];
}> {
  return apiFetch('/api/admin/my-labels');
}

export async function shareAdminLabelToUser(
  labelName: string,
  targetUserId: string,
): Promise<LabelShareRecord> {
  const res = await apiFetch<{ share: LabelShareRecord }>('/api/admin/share-by-label', {
    method: 'POST',
    body: JSON.stringify({ label_name: labelName, target_user_id: targetUserId }),
  });
  return res.share;
}

export async function fetchAdminMyScatSets(): Promise<AdminScatSetSummary[]> {
  const res = await apiFetch<{ sets: AdminScatSetSummary[] }>('/api/admin/my-scat-sets');
  return res.sets;
}

export async function fetchAdminMyLabelItems(
  labelName: string,
  excludeSetId?: string,
): Promise<AdminLabelItemCandidate[]> {
  const qs = new URLSearchParams({ label_name: labelName });
  if (excludeSetId) qs.set('exclude_set_id', excludeSetId);
  const res = await apiFetch<{ items: AdminLabelItemCandidate[] }>(
    `/api/admin/my-label-items?${qs.toString()}`,
  );
  return res.items;
}

export async function shareAdminScatSetToUser(input: {
  source_set_id: string;
  target_user_id: string;
  title_override?: string;
  include_comments?: boolean;
}): Promise<{
  set: ScatSetSummary;
  share: LabelShareRecord;
  copied_segments_count: number;
  copied_comments_count: number;
}> {
  return apiFetch('/api/admin/share-scat-set', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export type AppendStudentScatPayload =
  | {
      mode: 'label';
      label_name: string;
      item_ids?: string[];
      include_item_comments?: boolean;
      copy_coding_from_set_id?: string;
    }
  | {
      mode: 'scat_set';
      source_set_id: string;
      segment_ids?: string[];
      include_comments?: boolean;
    }
  | {
      mode: 'manual';
      source_label?: string;
      source_title?: string;
      source_author?: string;
      text_content: string;
      step1_notable_words?: string;
      step2_paraphrase?: string;
      step3_external_concept?: string;
      step4_theme?: string;
      questions_issues?: string;
    };

export async function appendToStudentScatSet(
  userId: string,
  setId: string,
  payload: AppendStudentScatPayload,
): Promise<{
  segments: ScatSegment[];
  skipped_count: number;
  share: LabelShareRecord | null;
}> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/scat-sets/${encodeURIComponent(setId)}/append`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchAdminUserScatSets(userId: string): Promise<ScatSetSummary[]> {
  const res = await apiFetch<{ sets: ScatSetSummary[] }>(
    `/api/admin/users/${encodeURIComponent(userId)}/scat-sets`,
  );
  return res.sets;
}

export async function fetchAdminUserScatSetDetail(
  userId: string,
  setId: string,
): Promise<{ set: ScatSet; segments: ScatSegment[]; comments: ScatComment[] }> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/scat-sets/${encodeURIComponent(setId)}`,
  );
}

// ── SCAT 4ステップ・コーディング・共同作業 ──

export async function fetchScatSets(): Promise<ScatSetSummary[]> {
  const res = await apiFetch<{ sets: ScatSetSummary[] }>('/api/scat/sets');
  return res.sets;
}

export async function createScatSet(input: {
  title: string;
  description: string;
  research_question: string;
  linked_label_name?: string;
}): Promise<ScatSetSummary> {
  const res = await apiFetch<{ set: ScatSetSummary }>('/api/scat/sets', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.set;
}

export async function updateScatSet(
  setId: string,
  input: Partial<
    Pick<ScatSet, 'title' | 'description' | 'research_question' | 'storyline' | 'linked_label_name'>
  >,
): Promise<ScatSet> {
  const res = await apiFetch<{ set: ScatSet }>(`/api/scat/sets/${encodeURIComponent(setId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return res.set;
}

export async function deleteScatSet(setId: string): Promise<void> {
  await apiFetch(`/api/scat/sets/${encodeURIComponent(setId)}`, { method: 'DELETE' });
}

export async function fetchScatSetDetail(
  setId: string,
): Promise<{ set: ScatSet; segments: ScatSegment[]; comments: ScatComment[] }> {
  return apiFetch(`/api/scat/sets/${encodeURIComponent(setId)}`);
}

export async function fetchScatImportSources(): Promise<ScatImportSources> {
  return apiFetch('/api/scat/import-sources');
}

export async function fetchScatImportCandidates(
  params: { type: 'search'; id: string } | { type: 'label'; name: string } | { type: 'code'; id: string },
): Promise<ScatImportCandidate[]> {
  const qs = new URLSearchParams({ type: params.type });
  if ('id' in params) qs.set('id', params.id);
  if ('name' in params) qs.set('name', params.name);
  const res = await apiFetch<{ items: ScatImportCandidate[] }>(`/api/scat/import-candidates?${qs.toString()}`);
  return res.items;
}

export async function importItemsToScatSet(
  setId: string,
  itemIds: string[],
  sourceLabel: string,
  linkedLabelName?: string,
): Promise<{ segments: ScatSegment[]; skipped_count: number }> {
  return apiFetch<{ segments: ScatSegment[]; skipped_count: number }>(
    `/api/scat/sets/${encodeURIComponent(setId)}/import`,
    {
      method: 'POST',
      body: JSON.stringify({
        item_ids: itemIds,
        source_label: sourceLabel,
        ...(linkedLabelName ? { linked_label_name: linkedLabelName } : {}),
      }),
    },
  );
}

export async function createManualScatSegment(
  setId: string,
  input: {
    text_content: string;
    source_title: string;
    source_author: string;
    source_label: string;
  },
): Promise<ScatSegment> {
  const res = await apiFetch<{ segment: ScatSegment }>(
    `/api/scat/sets/${encodeURIComponent(setId)}/segments`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return res.segment;
}

export async function updateScatSegment(
  segmentId: string,
  input: Partial<
    Pick<
      ScatSegment,
      | 'text_content'
      | 'source_title'
      | 'source_label'
      | 'step1_notable_words'
      | 'step2_paraphrase'
      | 'step3_external_concept'
      | 'step4_theme'
      | 'questions_issues'
    >
  >,
): Promise<ScatSegment> {
  const res = await apiFetch<{ segment: ScatSegment }>(
    `/api/scat/segments/${encodeURIComponent(segmentId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
  return res.segment;
}

export async function deleteScatSegment(segmentId: string): Promise<void> {
  await apiFetch(`/api/scat/segments/${encodeURIComponent(segmentId)}`, { method: 'DELETE' });
}

export async function createScatComment(
  segmentId: string,
  input: {
    target_step: ScatCommentTarget;
    comment_type: 'comment' | 'suggestion';
    comment_text: string;
    suggested_text?: string;
  },
): Promise<ScatComment> {
  const res = await apiFetch<{ comment: ScatComment }>(
    `/api/scat/segments/${encodeURIComponent(segmentId)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return res.comment;
}

export async function updateScatCommentStatus(
  commentId: string,
  input: { status: 'open' | 'resolved' | 'applied'; apply_to_segment?: boolean },
): Promise<{ comment: ScatComment; updated_segment: ScatSegment | null }> {
  return apiFetch(`/api/scat/comments/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteScatComment(commentId: string): Promise<void> {
  await apiFetch(`/api/scat/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
}

export async function generateScatAiPrototype(input: {
  segment_id: string;
  target_step: ScatStepKey | 'all';
  text_content?: string;
  step1_notable_words?: string;
  step2_paraphrase?: string;
  step3_external_concept?: string;
  step4_theme?: string;
  questions_issues?: string;
  research_question?: string;
}): Promise<{ model: string; target_step: ScatStepKey | 'all'; draft: ScatAiDraft }> {
  return apiFetch('/api/scat/ai/prototype', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
