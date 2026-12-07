export type UserRole = 'admin' | 'user';

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string;
  role: UserRole;
}

export interface UserSearchLimits {
  max_per_search: number;
  daily_limit: number;
  daily_used: number;
  options: number[];
}

export interface SearchQuota {
  /** 本日（日本時間）の取得件数（今回分を含む） */
  daily_used: number;
  /** 1 日あたりの取得件数の上限 */
  daily_limit: number;
  /** 1 回あたりの取得件数の上限 */
  max_per_search: number;
  /** 今回許可された件数 */
  granted: number;
}

/**
 * 収集アイテムのソース種別。
 * 新規に検索できるのは 'twitter' と 'news' のみ。'blog' / 'web' は旧 Gemini 検索で
 * 保存された過去データの表示用に残している。
 */
export type SourceType = 'twitter' | 'news' | 'blog' | 'web';

export interface Search {
  id: string;
  user_id: string;
  query_and: string[];
  query_or: string[];
  query_not: string[];
  selected_sources: SourceType[];
  total_results: number;
  created_at: string;
}

export interface ScrapedItem {
  id: string;
  search_id: string;
  user_id: string;
  source_type: SourceType;
  title: string;
  content: string;
  url: string;
  author_name: string;
  published_at: string | null;
  raw_metadata: Record<string, unknown>;
  created_at: string;
  /** X 上で利用不能になり、規約に基づき本文を削除した日時 */
  content_removed_at?: string | null;
  /** X API で最後に現状確認した日時 */
  compliance_checked_at?: string | null;
}

export interface QualitativeCode {
  id: string;
  user_id: string;
  name: string;
  color_hex: string;
  description: string;
  created_at: string;
}

export interface ItemCoding {
  id: string;
  item_id: string;
  code_id: string;
  user_id: string;
  memo: string;
  created_at: string;
}

export interface ScrapedItemWithCodes extends ScrapedItem {
  codings: (ItemCoding & { code: QualitativeCode })[];
}

export interface SearchQuery {
  queryAnd: string[];
  queryOr: string[];
  queryNot: string[];
  selectedSources: SourceType[];
  limit: number;
}

export interface AdminLabel {
  id: string;
  item_id: string;
  label_name: string;
  color_hex: string;
}

export interface AdminComment {
  id: string;
  item_id: string;
  comment_text: string;
  created_at: string;
}

export interface AdminProfile {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string;
  role: UserRole;
  created_at: string;
}

export interface UsageStat {
  api_type: string;
  total_calls: number;
  total_results: number;
  last_used: string | null;
}

export interface DailyUsage {
  day: string;
  api_type: string;
  calls: number;
  results: number;
}

export interface UserCodingSummary {
  id: string;
  item_id: string;
  code_id: string;
  memo: string;
  code: { name: string; color_hex: string } | null;
  item: { title: string; content: string } | null;
}

export interface AdminLabelSummary {
  label_name: string;
  color_hex: string;
  item_count: number;
}

export type LabelShareType = 'search_copy' | 'scat_set_copy' | 'scat_set_append';

export interface LabelShareRecord {
  id: string;
  label_name: string;
  to_user_id: string;
  to_user_email: string;
  to_user_display_name: string;
  copied_search_id: string | null;
  item_count: number;
  labels_copied?: number;
  comments_copied?: number;
  share_type?: LabelShareType;
  source_set_id?: string | null;
  target_set_id?: string | null;
  created_at: string;
}

export type ScatStepKey = 'step1' | 'step2' | 'step3' | 'step4' | 'questions';
export type ScatCommentTarget = 'general' | ScatStepKey;

export interface ScatSet {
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

export interface ScatSetSummary extends ScatSet {
  segment_count: number;
  completed_count: number;
  open_comment_count: number;
}

export interface AdminScatSetSummary extends ScatSetSummary {
  coded_count: number;
}

export interface AdminLabelItemCandidate {
  id: string;
  source_type: SourceType;
  title: string;
  content: string;
  url: string;
  author_name: string;
  published_at: string | null;
  created_at: string;
  comment_count: number;
  already_in_set: boolean;
}

export interface ScatSegment {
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

export interface ScatComment {
  id: string;
  segment_id: string;
  set_id: string;
  author_user_id: string;
  target_step: ScatCommentTarget;
  comment_type: 'comment' | 'suggestion';
  comment_text: string;
  suggested_text: string;
  status: 'open' | 'resolved' | 'applied';
  created_at: string;
  author_display_name?: string;
  author_email?: string;
  author_role?: UserRole;
}

export interface ScatImportSources {
  searches: Omit<Search, 'user_id'>[];
  labels: AdminLabelSummary[];
  codes: Array<{ id: string; name: string; color_hex: string; item_count: number }>;
}

export interface ScatImportCandidate {
  id: string;
  search_id: string;
  source_type: SourceType;
  title: string;
  content: string;
  url: string;
  author_name: string;
  published_at: string | null;
  created_at: string;
  labels: string[];
}

export type ScatAiDraft = Partial<Record<ScatStepKey, string>>;
