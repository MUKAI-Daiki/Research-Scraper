/*
# 旧 Gemini（Grounding with Google Search）由来の保存データの削除

## 背景
Gemini API 追加利用規約は、Grounded Results / Links の保存・分析・データベース化を
禁じている。旧実装で収集データとして保存された Gemini のグラウンディング結果
（raw_metadata->>'source' が 'gemini_grounding' / 'gemini_no_grounding'）を削除する。

## 方針
- 見出し・本文・URL・投稿者名・メタデータを消去し、削除済みの案内文に置き換える。
- 行そのものは残す（学生が付与した質的コード・考察メモ、教員のラベル・コメントを保全するため）。
- 再実行しても結果は変わらない（content_removed_at IS NULL の行のみ対象）。

## 注意
- 実行前にバックアップを取得し、学生へ周知すること。
*/

UPDATE public.scraped_items
SET title = '',
    content = '［旧Web検索（Gemini）の結果は、提供元の利用規約に基づき削除しました］',
    url = '',
    author_name = '',
    raw_metadata = jsonb_build_object(
      'source', raw_metadata->>'source',
      'removed', true,
      'removed_reason', 'gemini_grounding_terms'
    ),
    content_removed_at = now()
WHERE raw_metadata->>'source' IN ('gemini_grounding', 'gemini_no_grounding')
  AND content_removed_at IS NULL;
