-- SCAT 教員－学生ワークフロー最適化（初期コーディング付きセット共有・差分追記・原本追跡・共有履歴統合）

-- 1. scat_sets に連携ラベルおよび共有元メタデータを追加
ALTER TABLE scat_sets ADD COLUMN linked_label_name TEXT NOT NULL DEFAULT '';
ALTER TABLE scat_sets ADD COLUMN source_set_id TEXT REFERENCES scat_sets(id) ON DELETE SET NULL;
ALTER TABLE scat_sets ADD COLUMN shared_from_admin_id TEXT REFERENCES profiles(id) ON DELETE SET NULL;
ALTER TABLE scat_sets ADD COLUMN shared_at TEXT;

CREATE INDEX IF NOT EXISTS idx_scat_sets_source_set
  ON scat_sets(source_set_id);
CREATE INDEX IF NOT EXISTS idx_scat_sets_shared_from
  ON scat_sets(shared_from_admin_id);

-- 2. scat_segments に原本アイテム・元セグメント・追加者追跡カラムを追加
ALTER TABLE scat_segments ADD COLUMN origin_item_id TEXT REFERENCES scraped_items(id) ON DELETE SET NULL;
ALTER TABLE scat_segments ADD COLUMN origin_segment_id TEXT REFERENCES scat_segments(id) ON DELETE SET NULL;
ALTER TABLE scat_segments ADD COLUMN added_by_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL;

-- 既存セグメントの origin_item_id を安全にバックフィル（同一セット内で重複がある場合は先頭行のみ設定）
UPDATE scat_segments
SET origin_item_id = source_item_id
WHERE origin_item_id IS NULL
  AND source_item_id IS NOT NULL
  AND id = (
    SELECT s2.id FROM scat_segments s2
    WHERE s2.set_id = scat_segments.set_id
      AND s2.source_item_id = scat_segments.source_item_id
    ORDER BY s2.segment_order ASC, s2.created_at ASC, s2.id ASC
    LIMIT 1
  );

CREATE INDEX IF NOT EXISTS idx_scat_segments_origin_item
  ON scat_segments(origin_item_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_scat_segments_set_origin_item
  ON scat_segments(set_id, origin_item_id)
  WHERE origin_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_scat_segments_set_origin_seg
  ON scat_segments(set_id, origin_segment_id)
  WHERE origin_segment_id IS NOT NULL;

-- 3. label_shares を検索共有・SCAT新規共有・SCAT差分追記の統合履歴へ拡張
ALTER TABLE label_shares ADD COLUMN share_type TEXT NOT NULL DEFAULT 'search_copy'
  CHECK (share_type IN ('search_copy', 'scat_set_copy', 'scat_set_append'));
ALTER TABLE label_shares ADD COLUMN source_set_id TEXT REFERENCES scat_sets(id) ON DELETE SET NULL;
ALTER TABLE label_shares ADD COLUMN target_set_id TEXT REFERENCES scat_sets(id) ON DELETE SET NULL;
