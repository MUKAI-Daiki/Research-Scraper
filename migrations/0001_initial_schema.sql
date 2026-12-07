-- Research Scraper & Coding Studio — Initial D1 Schema

-- 1. プロフィール・ロール（role = 'admin' が教員アカウント）
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE,
  email TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_email_unique
  ON profiles(lower(email))
  WHERE email <> '';

-- 2. セッション（生トークンは保存せず SHA-256 ハッシュのみ）
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- 3. 検索セッション
CREATE TABLE IF NOT EXISTS searches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  query_and TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(query_and)),
  query_or TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(query_or)),
  query_not TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(query_not)),
  selected_sources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(selected_sources)),
  total_results INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_searches_user_id ON searches(user_id);
CREATE INDEX IF NOT EXISTS idx_searches_created_at ON searches(created_at DESC);

-- 4. 収集アイテム
CREATE TABLE IF NOT EXISTS scraped_items (
  id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('twitter', 'news', 'blog', 'web')),
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  raw_metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(raw_metadata)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  content_removed_at TEXT,
  compliance_checked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_scraped_items_search_id ON scraped_items(search_id);
CREATE INDEX IF NOT EXISTS idx_scraped_items_user_id ON scraped_items(user_id);
CREATE INDEX IF NOT EXISTS idx_scraped_items_source_type ON scraped_items(source_type);
CREATE INDEX IF NOT EXISTS idx_scraped_items_x_compliance
  ON scraped_items(compliance_checked_at)
  WHERE source_type = 'twitter' AND content_removed_at IS NULL;

-- 5. 質的コード
CREATE TABLE IF NOT EXISTS qualitative_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#6B7280',
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_qualitative_codes_user_id ON qualitative_codes(user_id);

-- 6. アイテムとコードの紐付け（＋考察メモ）
CREATE TABLE IF NOT EXISTS item_codings (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
  code_id TEXT NOT NULL REFERENCES qualitative_codes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  memo TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (item_id, code_id)
);
CREATE INDEX IF NOT EXISTS idx_item_codings_item_id ON item_codings(item_id);
CREATE INDEX IF NOT EXISTS idx_item_codings_code_id ON item_codings(code_id);
CREATE INDEX IF NOT EXISTS idx_item_codings_user_id ON item_codings(user_id);

-- 7. 外部 API 利用ログ（'gemini' は廃止前の過去ログ）
CREATE TABLE IF NOT EXISTS api_usage_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  api_type TEXT NOT NULL CHECK (api_type IN ('x_api', 'news_api', 'gemini')),
  endpoint TEXT NOT NULL DEFAULT '',
  result_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_api_usage_user_id ON api_usage_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_api_usage_created_at ON api_usage_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_usage_api_type ON api_usage_logs(api_type);

-- 8. 取得件数の台帳（検索ごとの予約件数。検索後に実取得件数へ減額）
CREATE TABLE IF NOT EXISTS search_quota_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_search_quota_events_user_created
  ON search_quota_events(user_id, created_at DESC);

-- 9. 管理者ラベル
CREATE TABLE IF NOT EXISTS admin_labels (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
  admin_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  label_name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#F59E0B',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_labels_item_id ON admin_labels(item_id);

-- 10. 管理者コメント
CREATE TABLE IF NOT EXISTS admin_comments (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
  admin_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  comment_text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_comments_item_id ON admin_comments(item_id);
