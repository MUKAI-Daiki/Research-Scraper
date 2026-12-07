/*
# X コンテンツのコンプライアンス同期用カラム追加

## 背景
X Developer Policy「Content compliance」では、X コンテンツをオフライン保存する場合、
X 上で削除・変更（非公開化・凍結・編集等）されたコンテンツを、合理的に可能な限り
速やかに（削除要請受領後は24時間以内に）削除・更新することが求められる。

## 変更
- `scraped_items.content_removed_at` — X 上で利用不能になったため本文を削除した日時
- `scraped_items.compliance_checked_at` — 最後に X API で現状確認した日時
- Edge Function `x-compliance-sync` が定期実行でこれらを更新する。

## 設計方針
- 投稿が利用不能になった場合、行は削除せず「本文・投稿者名・メタデータ」のみ消去する。
  学生が作成した質的コード・考察メモ（学生の知的成果物）を保全するため。
*/

ALTER TABLE public.scraped_items
  ADD COLUMN IF NOT EXISTS content_removed_at timestamptz,
  ADD COLUMN IF NOT EXISTS compliance_checked_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_scraped_items_x_compliance
  ON public.scraped_items(compliance_checked_at NULLS FIRST)
  WHERE source_type = 'twitter' AND content_removed_at IS NULL;
