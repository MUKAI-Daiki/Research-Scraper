/*
# ニュース記事検索 API への切り替え（Gemini 廃止）

## 背景
Web ソースの収集に使っていた Gemini API（Grounding with Google Search）は、
検索結果の保存・分析・リンク収集を禁じる同 API の追加利用規約に適合しないため廃止し、
ニュース記事検索 API（GNews / NewsData.io）に切り替える。
検索ソースは X（twitter）とニュース（news）のみとする。

## 変更
- `api_usage_logs.api_type` に 'news_api' を追加
  （'gemini' は過去ログの保持のため残す。新規の記録は発生しない）
*/

ALTER TABLE public.api_usage_logs
  DROP CONSTRAINT IF EXISTS api_usage_logs_api_type_check;

ALTER TABLE public.api_usage_logs
  ADD CONSTRAINT api_usage_logs_api_type_check
  CHECK (api_type IN ('x_api', 'news_api', 'gemini'));
