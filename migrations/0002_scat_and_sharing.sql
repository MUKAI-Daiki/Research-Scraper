-- ラベルベースのユーザー共有履歴、および SCAT 4ステップ・コーディング・共同作業用テーブル

-- 1. 教員によるラベル付き記述のユーザー共有履歴（スナップショットコピーの記録）
CREATE TABLE IF NOT EXISTS label_shares (
  id TEXT PRIMARY KEY,
  from_admin_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  to_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  label_name TEXT NOT NULL,
  copied_search_id TEXT REFERENCES searches(id) ON DELETE SET NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_label_shares_from_admin
  ON label_shares(from_admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_label_shares_to_user
  ON label_shares(to_user_id, created_at DESC);

-- 2. SCAT 記述セット
CREATE TABLE IF NOT EXISTS scat_sets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  research_question TEXT NOT NULL DEFAULT '',
  storyline TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_scat_sets_user_updated
  ON scat_sets(user_id, updated_at DESC);

-- 3. SCAT セグメント（各記述行と 4ステップ・疑問課題）
CREATE TABLE IF NOT EXISTS scat_segments (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL REFERENCES scat_sets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  source_item_id TEXT REFERENCES scraped_items(id) ON DELETE SET NULL,
  segment_order INTEGER NOT NULL DEFAULT 0,
  source_label TEXT NOT NULL DEFAULT '',
  source_title TEXT NOT NULL DEFAULT '',
  source_author TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  text_content TEXT NOT NULL,
  step1_notable_words TEXT NOT NULL DEFAULT '',
  step2_paraphrase TEXT NOT NULL DEFAULT '',
  step3_external_concept TEXT NOT NULL DEFAULT '',
  step4_theme TEXT NOT NULL DEFAULT '',
  questions_issues TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_scat_segments_set_order
  ON scat_segments(set_id, segment_order ASC);
CREATE INDEX IF NOT EXISTS idx_scat_segments_user_id
  ON scat_segments(user_id);
CREATE INDEX IF NOT EXISTS idx_scat_segments_source_item
  ON scat_segments(source_item_id);

-- 4. SCAT コメント・提案（教員とユーザーの共同作業スレッド）
CREATE TABLE IF NOT EXISTS scat_comments (
  id TEXT PRIMARY KEY,
  segment_id TEXT NOT NULL REFERENCES scat_segments(id) ON DELETE CASCADE,
  set_id TEXT NOT NULL REFERENCES scat_sets(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  target_step TEXT NOT NULL DEFAULT 'general'
    CHECK (target_step IN ('general', 'step1', 'step2', 'step3', 'step4', 'questions')),
  comment_type TEXT NOT NULL DEFAULT 'comment'
    CHECK (comment_type IN ('comment', 'suggestion')),
  comment_text TEXT NOT NULL,
  suggested_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'applied')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_scat_comments_segment_created
  ON scat_comments(segment_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_scat_comments_set_id
  ON scat_comments(set_id);
