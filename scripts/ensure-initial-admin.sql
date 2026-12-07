-- 初期管理者（d-mukai@nua.ac.jp）を最初から管理者権限で登録・確定する

-- 1. 既に移行済みデータ等に行がある場合は既存 UUID を保持して admin に設定
UPDATE profiles
SET role = 'admin',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE lower(email) = 'd-mukai@nua.ac.jp';

-- 2. 未登録の場合（新規環境）は最初から管理者として登録（初回 Google ログイン時に google_sub を紐付け）
INSERT INTO profiles (id, google_sub, email, display_name, avatar_url, role)
SELECT
  lower(
    hex(randomblob(4)) || '-' ||
    hex(randomblob(2)) || '-4' ||
    substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) ||
    substr(hex(randomblob(2)), 2) || '-' ||
    hex(randomblob(6))
  ),
  NULL,
  'd-mukai@nua.ac.jp',
  '',
  '',
  'admin'
WHERE NOT EXISTS (
  SELECT 1 FROM profiles WHERE lower(email) = 'd-mukai@nua.ac.jp'
);
