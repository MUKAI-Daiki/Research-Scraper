# **Webスクレイピング・データ収集システム システム設計書**

本ドキュメントは、学生の研究・探究活動を支援する「Research Scraper & Coding Studio（AIスクレイピングおよび質的データコーディングWebシステム）」の基本設計・詳細設計書である。

## **文書情報**

| 項目 | 内容 |
| :--- | :--- |
| 版数 | 2.2 |
| 最終更新日 | 2026-11-28 |
| 対象リポジトリ | `Research-Scraper`（フロントエンド: `src/`、バックエンド: `supabase/`） |
| 関連文書 | `docs/Cloudflare移設_システム設計書.md`（移設計画） |

### 改訂履歴

| 版数 | 日付 | 内容 |
| :--- | :--- | :--- |
| 1.0 | 2026-09 | 初版（Bolt.new による初期構築時の設計） |
| 2.0 | 2026-11-28 | 実装済みマイグレーション（RLS 強化・管理者機能・API 利用ログ・集計ビュー）を反映。ログイン必須化・`@nua.ac.jp` ドメイン制限・検索回数制限・X コンテンツのコンプライアンス同期を追加。Gemini モデルを `gemini-3.8-flash`（環境変数で切替）に変更。最新の外部 API 規約との適合状況を追記。プライバシーポリシー・利用規約の改定内容を反映 |
| 2.1 | 2026-11-28 | Gemini API（Grounding with Google Search）を規約不適合のため廃止し、ニュース記事検索 API（GNews / NewsData.io を環境変数で切替）に置き換え。検索ソースを X とニュースの 2 種に限定。`api_usage_logs.api_type` に `news_api` を追加。旧 Gemini 由来データの取り扱いを追記 |
| 2.2 | 2026-11-28 | ニュース API を GNews（アカデミック利用、1 日 1,000 リクエスト）に確定。利用制限を「検索回数」から「ロール別の取得件数」に変更（学生: 1 回 20 件・1 日 100 件、教員・管理者: 1 回 40 件・1 日 500 件）。旧 Gemini 由来データを削除するマイグレーションを追加 |

---

# **1. システム概要**

## **1.1 目的**

学生が研究テーマに応じた情報（X の公開ポスト、ニュース記事）を収集・蓄積し、ブラウザ上で閲覧・質的コーディング（タグ付け・分類・考察メモ作成）・データ出力（CSV / JSON）までを一元管理できる環境を提供する。教員は学生の収集データ・コーディング結果を閲覧し、フィードバック（ラベル・コメント）を行う。

## **1.2 利用者とロール**

| ロール | 対象 | 権限 |
| :--- | :--- | :--- |
| 学生（`user`） | `@nua.ac.jp` の Google アカウント | 自身のデータのみ作成・閲覧・更新・削除 |
| 教員（`admin`） | `@nua.ac.jp` の Google アカウントのうち、運営者が教員権限を付与したもの | 全利用者のデータを**閲覧のみ**（編集・削除不可）。管理者ラベル・コメントの付与、API 利用状況の閲覧 |

> **注**: プライバシーポリシー・利用規約上の「教員アカウント（管理者を含む）」は、`profiles.role = 'admin'` のアカウントを指す。

## **1.3 コア構成方針**

* **フロントエンド**: React + Vite + Tailwind CSS（SPA、ハッシュルーティング）
* **バックエンド / DB / 認証**: Supabase（Google OAuth 認証、PostgreSQL、Row Level Security、Edge Functions）
* **データ収集エンジン**（検索ソースは X とニュースの 2 種に限定）:
  1. **X API v2（Recent Search）**: 公式 API（従量課金）による X ポストの収集
  2. **ニュース記事検索 API**: GNews API または NewsData.io（環境変数 `NEWS_PROVIDER` で切替）による日本のニュース記事の収集
     > 旧実装の Gemini API（Grounding with Google Search）は、検索結果の保存・分析を禁じる規約に適合しないため v2.1 で廃止した（7.3 参照）。

---

# **2. システムアーキテクチャ設計**

## **2.1 全体構成**

```mermaid
flowchart TD
    Browser["ブラウザ (学生・教員用 Web UI)"]
    Auth["Supabase Auth (Google OAuth, hd=nua.ac.jp)"]
    Trigger["auth.users BEFORE トリガー (ドメイン検証)"]
    Proxy["Edge Function: search-proxy (認証・ドメイン・取得件数の上限)"]
    Sync["Edge Function: x-compliance-sync (定期実行)"]
    Cron["pg_cron + pg_net (日次)"]
    DB[("Supabase PostgreSQL + RLS")]
    XApi["X API v2"]
    News["ニュース記事検索 API (GNews / NewsData.io)"]

    Browser -->|"① Google サインイン"| Auth
    Auth --> Trigger
    Browser -->|"② 検索 (ユーザー JWT)"| Proxy
    Proxy -->|"取得件数の予約 consume_search_quota()"| DB
    Proxy --> XApi
    Proxy --> News
    Browser -->|"③ データ保存・閲覧 (RLS)"| DB
    Cron -->|"x-cron-secret"| Sync
    Sync -->|"投稿の現状確認"| XApi
    Sync -->|"削除・更新"| DB
```

## **2.2 採用技術スタック一覧**

| レイヤー | 技術 / サービス | 選定理由・備考 |
| :--- | :--- | :--- |
| **開発環境** | Git リポジトリ + ローカル開発（Vite） | 初期構築は Bolt.new。現在は Bolt.new 非依存での運用・移設を予定 |
| **フロントエンド** | React 18, Vite 5, Tailwind CSS 3, Lucide React | 軽量 SPA。管理画面・規約ページは遅延読み込み |
| **バックエンド** | Supabase Edge Functions（Deno / TypeScript） | API キーの秘匿、外部 API の呼び出し、認証・回数制限の強制 |
| **認証** | Supabase Auth（Google OAuth 2.0） | `@nua.ac.jp` アカウントのみ許可（多層で強制、3.1 参照） |
| **データベース** | Supabase Database（PostgreSQL） | リレーショナルモデル、RLS による行単位のアクセス制御 |
| **セキュリティ** | Row Level Security（PERMISSIVE + RESTRICTIVE） | 学生間のデータ隔離、教員の閲覧専用アクセス、ドメイン外の遮断 |
| **データソース 1** | X API v2（`GET /2/tweets/search/recent`） | 公式エンドポイントによる X ポスト取得 |
| **データソース 2** | ニュース記事検索 API（GNews API `GET /api/v4/search` または NewsData.io `GET /api/1/latest`） | 保存・研究利用が規約上認められる API を採用（7.2）。`NEWS_PROVIDER` で切替 |

---

# **3. 機能要件・機能設計**

## **3.1 認証・ユーザー管理機能**

* **Google OAuth 認証**: 学生・教員は Google アカウントでサインインする。
* **ドメイン制限（`@nua.ac.jp` のみ）**: 以下の 4 層で強制する。サブドメイン（例: `@xx.nua.ac.jp`）は許可しない。

| 層 | 実装 | 役割 |
| :--- | :--- | :--- |
| ① 画面 | `signInWithOAuth` に `hd=nua.ac.jp`、`prompt=select_account` を付与。サインイン後にメールドメインを検証し、ドメイン外なら即サインアウト（`src/contexts/AuthContext.tsx`、`src/lib/authDomain.ts`） | UX（アカウント選択の誘導・エラー表示） |
| ② 登録 | `auth.users` の BEFORE INSERT / BEFORE UPDATE OF email トリガー `enforce_allowed_email_domain()` | ドメイン外アカウントの新規登録・メール変更を拒否 |
| ③ DB | 全データテーブルの RESTRICTIVE ポリシー `restrict_to_allowed_domain`（`is_allowed_user()`：JWT の `email` を検証） | 既存のドメイン外アカウントを含め、DB の読み書きを遮断 |
| ④ API | `search-proxy` でメールドメインを検証し、ドメイン外は `403` | 有料 API の利用を遮断 |

* **プロフィール自動作成**: `auth.users` への登録時に `handle_new_user()` トリガーが `profiles` を作成する。
* **教員（管理者）ロール**: `profiles.role`。一般ユーザーは `role` 列を更新できない（列権限を REVOKE 済み）。

## **3.2 検索・スクレイピング機能**

* **キーワード指定**: AND（すべてを含む）/ OR（いずれかを含む）/ NOT（除外）
* **ソース選択**: X（`twitter`）/ ニュース記事（`news`）の 2 種。未選択の場合は両方を検索する。それ以外の値はサーバー側で `400` として拒否する（`blog` / `web` は旧 Gemini 検索で保存された過去データの表示にのみ残す）。
* **取得件数**: ロール別に 1 回あたりの上限を設け、画面の選択肢もロールに合わせる（学生: 10 / 20 件、教員・管理者: 10 / 20 / 40 件。初期値 10 件）。上限を超える値はサーバー側で上限に丸める。X とニュースを同時に選んだ場合は、X に 40%、ニュースに 60% を割り振る。ニュースの実際の取得件数は `NEWS_PAGE_SIZE` × `NEWS_MAX_PAGES` が上限となる。
* **一部ソースの失敗**: 片方の API が失敗しても、もう片方の結果は返す。失敗したソースは `warnings` として画面に通知する。
* **ログイン必須**: `search-proxy` は、有効なユーザーのアクセストークンがない呼び出し（未ログイン、anon キーのみ）を `401` で拒否する。
* **取得件数の上限（クォータ）**:

| ロール | 1 回あたり | 1 日あたり（日本時間） | 環境変数 |
| :--- | :---: | :---: | :--- |
| 学生（`user`） | 20 件 | 100 件 | `STUDENT_MAX_PER_SEARCH` / `STUDENT_DAILY_ITEM_LIMIT` |
| 教員・管理者（`admin`） | 40 件 | 500 件 | `TEACHER_MAX_PER_SEARCH` / `TEACHER_DAILY_ITEM_LIMIT` |

  * ロールは `search-proxy` がサーバー側で `profiles.role` から判定する（画面から送られた値は使わない）。
  * 外部 API を呼ぶ前に `consume_search_quota()` で、本日の取得件数の合計に対して要求件数を**予約**する。残り枠が要求件数より少ない場合は残り枠の範囲で許可し、件数を調整した旨を `warnings` で通知する。残り枠が 0 の場合は `429`。advisory lock により同時実行でも上限を超えない。
  * 検索後、実際に取得できた件数が予約より少なければ `settle_search_quota()` で予約を減額する（外部 API のエラーで 0 件だった場合は 0 件として確定する）。
  * 判定処理自体が失敗した場合は、安全側に倒して検索を拒否する（`500`）。
  * 検索が成功すると、画面に本日の残り件数を表示する。
* **利用ログ**: 認証済みの全検索について、`api_usage_logs` に API 種別・件数を記録する。

## **3.3 データ閲覧・コーディング機能**

* **一覧表示**: ソース種別、タイトル / 投稿者、本文抜粋、URL、収集日時。外部 URL は `http` / `https` のみリンク化する（`safeExternalUrl`）。
* **質的コーディング**: 学生が自由にコード（名称・色・説明）を作成してアイテムに付与し、付与ごとに考察メモを記述する。
* **インライン検索・フィルタ**: 収集済みデータ内の絞り込み、コードによるフィルタ。

## **3.4 教員（管理者）機能**

* **ユーザー一覧**: 全利用者のプロフィール一覧。
* **ユーザー詳細**: 対象学生の検索履歴・収集データ・コード・コーディング（閲覧のみ）。
* **フィードバック**: 収集アイテムへの管理者ラベル・コメントの付与と削除（削除できるのは作成した本人のみ）。学生は自分のアイテムに付いたフィードバックを閲覧できる。
* **API 利用状況**: API 種別ごとの累計と日別集計（`api_usage_summary` / `api_usage_daily`）。

## **3.5 エクスポート機能**

* **CSV 出力**: UTF-8 BOM 付き。セル先頭が `=`, `+`, `-`, `@` の場合はシングルクォートを付けてエスケープする（CSV インジェクション対策）。
* **JSON 出力**: アイテムとコーディング結果を全属性で出力する。
* X 投稿のエクスポートは、X 開発者ポリシーの範囲内で利用する（7.1 参照）。

## **3.6 X コンテンツのコンプライアンス同期**

* Edge Function `x-compliance-sync` を日次で実行し、保存済みの X 投稿を `GET /2/tweets` で再確認する（100 件ずつ）。
  * **削除・非公開化・凍結等で取得できない投稿**: タイトル・本文・投稿者名・メタデータを消去し、本文を削除済みの案内文に置き換え、`content_removed_at` を記録する。
  * **編集された投稿**: `edit_history_tweet_ids` から最新版を取得し、本文を更新する。
  * 行は削除しない（学生が付けたコード・考察メモは学生の成果物として残す）。
* 再確認の間隔（`COMPLIANCE_RECHECK_HOURS`、既定 24 時間）と 1 回の上限件数（`COMPLIANCE_MAX_PER_RUN`、既定 1000）を環境変数で設定する。X API が `429` を返した場合は途中で止め、次回に再開する。

---

# **4. データベース設計（Supabase / PostgreSQL）**

## **4.1 マイグレーション一覧**

| ファイル | 内容 |
| :--- | :--- |
| `20260919170703_create_initial_schema.sql` | `searches` / `scraped_items` / `qualitative_codes` / `item_codings` の作成、操作別の RLS、インデックス |
| `20260919180203_scope_scraped_items_writes_to_owned_search.sql` | `scraped_items` の INSERT / UPDATE で、親の `searches` が本人のものかを検証 |
| `20260919180229_scope_item_codings_writes_to_owned_rows.sql` | `item_codings` の INSERT / UPDATE で、`item_id`・`code_id` が両方とも本人のものかを検証（UNIQUE 制約を悪用した妨害も防止） |
| `20260926101716_add_admin_role_and_api_usage.sql` | `profiles`、`api_usage_logs`、`is_admin()`、`handle_new_user()` トリガー、教員の閲覧用 SELECT ポリシー、`role` 列の更新権限 REVOKE |
| `20260928232233_add_admin_labels_and_comments.sql` | `admin_labels` / `admin_comments` と RLS |
| `20260929113935_add_api_usage_stats_view.sql` | 集計ビュー `api_usage_summary` / `api_usage_daily` |
| `20261128090000_restrict_login_domain_and_add_search_quota.sql` | ドメイン判定関数、`auth.users` のドメイン検証トリガー、`search_quota_events`、`consume_search_quota()` / `settle_search_quota()`、全テーブルの RESTRICTIVE ポリシー、集計ビューの `security_invoker` 化 |
| `20261128090100_add_x_content_compliance_columns.sql` | `scraped_items.content_removed_at` / `compliance_checked_at` とインデックス |
| `20261128100000_switch_web_search_to_news_api.sql` | `api_usage_logs.api_type` の CHECK 制約に `news_api` を追加（`gemini` は過去ログ用に残す） |
| `20261128100100_purge_gemini_grounding_results.sql` | 旧 Gemini 由来の保存データの見出し・本文・URL・メタデータを削除（行・コード・メモは保持） |

## **4.2 テーブル定義（現行の最終状態）**

```sql
-- 1. プロフィール・ロール
CREATE TABLE profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  display_name text NOT NULL DEFAULT '',
  avatar_url text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. 検索セッション
CREATE TABLE searches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  query_and text[] NOT NULL DEFAULT '{}',
  query_or text[] NOT NULL DEFAULT '{}',
  query_not text[] NOT NULL DEFAULT '{}',
  selected_sources text[] NOT NULL DEFAULT '{}',
  total_results integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. 収集アイテム（新規に保存される source_type は 'twitter' / 'news'。'blog' / 'web' は旧 Gemini 由来の過去データ）
CREATE TABLE scraped_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  search_id uuid NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  source_type text NOT NULL,
  title text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  url text NOT NULL DEFAULT '',
  author_name text NOT NULL DEFAULT '',
  published_at timestamptz,
  raw_metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  content_removed_at timestamptz,       -- X 上で利用不能となり本文を削除した日時
  compliance_checked_at timestamptz     -- X API で最後に現状確認した日時
);

-- 4. 質的コード（タグ定義）
CREATE TABLE qualitative_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  color_hex text NOT NULL DEFAULT '#6B7280',
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. アイテムとコードの紐付け（＋考察メモ）
CREATE TABLE item_codings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
  code_id uuid NOT NULL REFERENCES qualitative_codes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  memo text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, code_id)
);

-- 6. 外部 API 利用ログ（Edge Function が service_role で記録）
CREATE TABLE api_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  api_type text NOT NULL CHECK (api_type IN ('x_api', 'news_api', 'gemini')),  -- 'gemini' は廃止前の過去ログ
  endpoint text NOT NULL DEFAULT '',
  result_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 7. 管理者ラベル
CREATE TABLE admin_labels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
  admin_user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  label_name text NOT NULL,
  color_hex text NOT NULL DEFAULT '#F59E0B',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. 管理者コメント
CREATE TABLE admin_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
  admin_user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  comment_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 9. 取得件数の台帳（consume_search_quota() / settle_search_quota() のみが書き込む）
CREATE TABLE search_quota_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),  -- 予約件数（検索後に実取得件数へ減額）
  created_at timestamptz NOT NULL DEFAULT now()
);
```

**主なインデックス**: `searches(user_id)`, `searches(created_at DESC)`, `scraped_items(search_id / user_id / source_type)`, `qualitative_codes(user_id)`, `item_codings(item_id / code_id / user_id)`, `api_usage_logs(user_id / created_at DESC / api_type)`, `admin_labels(item_id)`, `admin_comments(item_id)`, `search_quota_events(user_id, created_at DESC)`, `scraped_items(compliance_checked_at NULLS FIRST) WHERE source_type = 'twitter' AND content_removed_at IS NULL`

## **4.3 ビュー**

| ビュー | 内容 | 権限 |
| :--- | :--- | :--- |
| `api_usage_summary` | API 種別ごとの呼び出し回数・取得件数・最終利用日時 | `security_invoker = true`（`api_usage_logs` の教員限定 RLS がビュー経由でも適用される） |
| `api_usage_daily` | 日別（UTC）× API 種別の呼び出し回数・取得件数 | 同上 |

## **4.4 関数・トリガー**

| 名称 | 種別 | 内容 | 実行権限 |
| :--- | :--- | :--- | :--- |
| `is_admin()` | SQL / SECURITY DEFINER | 呼び出し元が `admin` ロールかどうか | authenticated |
| `is_allowed_email(text)` | SQL / IMMUTABLE | `^[^@[:space:]]+@nua\.ac\.jp$` に一致するか | authenticated, service_role |
| `is_allowed_user()` | SQL / STABLE | JWT の `email` が許可ドメインかどうか | authenticated, service_role |
| `handle_new_user()` | AFTER INSERT ON `auth.users` | `profiles` を作成。管理者メールアドレスに一致すれば `admin` | トリガー |
| `enforce_allowed_email_domain()` | BEFORE INSERT / UPDATE OF email ON `auth.users` | 許可ドメイン外なら例外を投げて登録・変更を拒否 | トリガー |
| `consume_search_quota(uuid, int, int)` | PL/pgSQL / SECURITY DEFINER | 本日（日本時間）の取得件数に対し、残り枠の範囲で要求件数を予約（advisory lock による直列化）。戻り値: `allowed`, `event_id`, `granted`, `daily_used`, `daily_limit` | **service_role のみ** |
| `settle_search_quota(uuid, int)` | SQL / SECURITY DEFINER | 予約件数を実取得件数に確定（減額のみ） | **service_role のみ** |

## **4.5 行セキュリティポリシー（RLS）**

すべてのテーブルで RLS を有効にする。PERMISSIVE ポリシー（操作ごとの許可条件）に加え、全テーブルに RESTRICTIVE ポリシー `restrict_to_allowed_domain`（`is_allowed_user()`）を AND 条件で適用する。

| テーブル | SELECT | INSERT | UPDATE | DELETE |
| :--- | :--- | :--- | :--- | :--- |
| `profiles` | 本人 OR 教員 | （ポリシーなし：トリガーのみ） | （ポリシーなし。`role` 列は REVOKE 済み） | （ポリシーなし） |
| `searches` | 本人 OR 教員 | 本人 | 本人 | 本人 |
| `scraped_items` | 本人 OR 教員 | 本人 **かつ** 親の `searches` が本人のもの | 本人 **かつ** 親の `searches` が本人のもの（USING / WITH CHECK） | 本人 |
| `qualitative_codes` | 本人 OR 教員 | 本人 | 本人 | 本人 |
| `item_codings` | 本人 OR 教員 | 本人 **かつ** `item_id`・`code_id` が両方とも本人のもの | 同左（USING / WITH CHECK） | 本人 |
| `api_usage_logs` | 教員のみ | （service_role のみ） | （なし） | （なし） |
| `admin_labels` / `admin_comments` | 教員 OR 対象アイテムの所有者 | 教員 | 教員 **かつ** 作成者本人 | 教員 **かつ** 作成者本人 |
| `search_quota_events` | 本人 OR 教員 | （service_role のみ：`consume_search_quota()`） | （service_role のみ：`settle_search_quota()`） | （なし） |
| **全テーブル（RESTRICTIVE）** | `is_allowed_user()` | `is_allowed_user()` | `is_allowed_user()` | `is_allowed_user()` |

> 「本人」は `auth.uid() = user_id`（`profiles` は `id`）、「教員」は `is_admin()` を意味する。教員には学生データへの INSERT / UPDATE / DELETE 権限を付与しない。

---

# **5. 外部 API 連携仕様**

## **5.1 X API v2（Recent Search）**

* **エンドポイント**: `GET https://api.twitter.com/2/tweets/search/recent`
* **認証方式**: Bearer Token（アプリ単位の認証）。`X_BEARER_TOKEN` は Edge Function のシークレットに保存する。
* **クエリの組み立て**: AND は半角スペース区切り、OR は `(A OR B)`、NOT は `-word`。ノイズ除外に `-is:retweet` を付ける。512 文字を超える部分は切り捨てる。
* **取得パラメータ**: `max_results` は 10〜100 に丸める（API の最小値が 10 のため、指定件数が 10 未満でも 10 件分を取得する点に注意）。`tweet.fields=created_at,author_id,text,public_metrics`、`expansions=author_id`、`user.fields=name,username`。
* **正規化**: `source_type = 'twitter'`。URL は `https://x.com/{username}/status/{id}`。`raw_metadata` には `tweet_id` と `public_metrics` を入れる。
* **コンプライアンス同期**: 3.6 のとおり（`GET /2/tweets?ids=`）。

## **5.2 ニュース記事検索 API（GNews / NewsData.io）**

* **プロバイダの切替**: 環境変数 `NEWS_PROVIDER`（`gnews`（既定・採用）または `newsdata`）と `NEWS_API_KEY`。**本番は GNews のアカデミック利用（1 日 1,000 リクエスト）を使用する**（申請中）。API キーは管理者が手動でシークレットに登録する。
* **エンドポイント**:

| プロバイダ | エンドポイント | 主なパラメータ | 備考 |
| :--- | :--- | :--- | :--- |
| GNews（採用） | `GET https://gnews.io/api/v4/search` | `q`, `lang`, `country`, `max`, `sortby=publishedAt`, `page`, `apikey` | `q` は 200 文字以内。1 ページ = 1 リクエスト。1 回あたりの最大件数・ページングの可否はアカデミック利用の承認内容に従う |
| NewsData.io（予備） | `GET https://newsdata.io/api/1/latest` | `q`, `language`, `country`, `size`, `page`（`nextPage` トークン）, `apikey` | `q` は 512 文字以内。`/latest` は直近 48 時間の記事。**データ表示箇所に「Powered by NewsData.io API」の帰属表示が必須** |

* **認証**: API キーは Edge Function から HTTPS でのみ送信する（両 API が公式に案内する `apikey` パラメータを使用）。リクエスト URL はログに出力しない。
* **クエリの組み立て**: 各キーワードをダブルクォートで囲み（日本語・記号を含む語への対策。キーワード中の `"` と括弧は除去）、`"A" AND "B" AND ("C" OR "D") NOT "E"` の形にする。文字数の上限を超える場合は、利用者に分かるメッセージを `warnings` で返す。
* **絞り込み**: `NEWS_LANGUAGE`（既定 `ja`）、`NEWS_COUNTRY`（既定 `jp`）。空文字を設定すると指定なし。
* **取得件数**: `NEWS_PAGE_SIZE`（既定 10）× `NEWS_MAX_PAGES`（既定 3）が上限。必要な件数に達した時点でページ取得を止める。2 ページ目以降の取得に失敗した場合（プランがページングに非対応など）は、1 ページ目までの結果を返す。
* **正規化**: `source_type = 'news'`、`title` は見出し、`content` は要約（description）と API が返す本文抜粋（無料プランで定型文が返る場合は除外）、`author_name` は媒体名、`published_at` は ISO 8601（UTC）。`raw_metadata` には `provider`, `article_id`, `source_name`, `source_url`, `language`, `creators` を入れる。重複 URL は除外する。
* **帰属表示**: 収集一覧（`DataList`）と教員のユーザー詳細画面に `NewsAttribution` を置き、NewsData.io 由来の記事が含まれる場合に帰属表示を出す。
* **利用ログ**: `api_usage_logs` に `api_type = 'news_api'`、`endpoint = '{provider}:search'` で記録する。

> **旧 Gemini 実装について**: Gemini API（Grounding with Google Search）は、検索結果の保存・分析・リンク収集を禁じる追加利用規約に適合しないため、v2.1 でコードから削除した。中継 URL を実 URL に解決する方式も、同規約が禁じる「Links を用いた遷移先ページの特定」に当たるため採用していない。

---

# **6. セキュリティ設計**

## **6.1 認証・認可**

* **ログイン必須**: `search-proxy` は `config.toml` の `verify_jwt = true` に加え、関数内でもアクセストークンからユーザーを取得し、取得できなければ `401`。従来型の anon キー（JWT）だけでは呼び出せない。
* **ドメイン制限**: 3.1 の 4 層で強制する。
* **データ隔離**: 4.5 の RLS。教員の閲覧専用アクセス以外では、他人のデータに触れられない。
* **管理者の付与**: `handle_new_user()` で管理者メールアドレスに一致すれば `admin`。Supabase Auth では Google 以外のログイン方法（メール＋パスワード等）を**無効化**して運用する。教員の追加は SQL で `profiles.role` を更新する（9 章）。

## **6.2 コスト保護**

1. **ログイン必須とドメイン制限**: 学外者・未ログインでは有料 API を呼べない。
2. **取得件数の上限**: ロール別の 1 回あたり・1 日あたりの上限（3.2）。ロールはサーバー側で判定する。
3. **ニュース API の利用枠**: 1 日 1,000 リクエスト（GNews アカデミック）に収まるよう運用する（8.6）。
4. **利用ログと集計**: 全検索を `api_usage_logs` に記録し、教員画面で監視する。

## **6.3 シークレット・環境変数**

| 名前 | 設定先 | 用途 |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` | フロントエンド（ビルド時） | Supabase への接続（公開前提のキー） |
| `X_BEARER_TOKEN` | Edge Function シークレット | X API |
| `NEWS_PROVIDER` | Edge Function シークレット（任意） | ニュース記事検索 API の種類（`gnews`（既定）/ `newsdata`） |
| `NEWS_API_KEY` | Edge Function シークレット（**管理者が手動で登録**） | ニュース記事検索 API のキー（GNews） |
| `NEWS_LANGUAGE` / `NEWS_COUNTRY` | Edge Function シークレット（任意） | 言語・国の絞り込み（既定 `ja` / `jp`。空文字で指定なし） |
| `NEWS_PAGE_SIZE` / `NEWS_MAX_PAGES` | Edge Function シークレット（任意） | 1 リクエストの件数・最大ページ数（既定 10 / 3。承認されたプランに合わせる） |
| `STUDENT_MAX_PER_SEARCH` / `STUDENT_DAILY_ITEM_LIMIT` | Edge Function シークレット（任意） | 学生の取得件数の上限（既定 20 / 100） |
| `TEACHER_MAX_PER_SEARCH` / `TEACHER_DAILY_ITEM_LIMIT` | Edge Function シークレット（任意） | 教員・管理者の取得件数の上限（既定 40 / 500） |
| `ALLOWED_ORIGINS` | Edge Function シークレット（任意） | CORS で許可するオリジン（カンマ区切り。未設定時は `*`） |
| `COMPLIANCE_CRON_SECRET` | Edge Function シークレット | `x-compliance-sync` の呼び出し認証 |
| `COMPLIANCE_RECHECK_HOURS` / `COMPLIANCE_MAX_PER_RUN` | Edge Function シークレット（任意） | コンプライアンス同期の間隔・件数 |

> `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` は Edge Function の実行環境に自動で設定される。service_role キーはフロントエンドに絶対に含めない。

## **6.4 Web アプリケーションの対策**

* **XSS**: React の自動エスケープに加え、第三者データの URL は `http` / `https` 以外をリンクにしない（`src/utils/url.ts`）。
* **CSV インジェクション**: 3.5 のとおり。
* **CORS**: `search-proxy` は `ALLOWED_ORIGINS` で本番オリジンに限定できる（本番では設定を推奨）。
* **エラー情報**: 外部 API の詳細なエラーはサーバーログにのみ出し、利用者にはメッセージとエラーコード（`UNAUTHENTICATED` / `DOMAIN_NOT_ALLOWED` / `QUOTA_EXCEEDED` 等）だけを返す。

---

# **7. 外部サービス規約との適合（2026-11-28 時点で確認）**

## **7.1 X Developer Agreement / Developer Policy**

| 規約上の要件 | 本システムの対応 | 状態 |
| :--- | :--- | :--- |
| オフラインで保存したコンテンツは X 上の現状と一致させる（削除・変更されたら、合理的に可能な限り速やかに、要請を受けた場合は 24 時間以内に削除・更新） | `x-compliance-sync` の日次実行（3.6） | ✅ 対応（日次での運用を前提。要請受付時は手動実行で 24 時間以内に処理） |
| 表示する内容は X API で取得した最新版とする | 同上（編集後の最新版に更新） | ✅ 対応 |
| 第三者への再配布は投稿 ID 等に限る。ただし、自動化されていない方法（スプレッドシートのダウンロード等）であれば、利用者 1 人あたり 1 日 50,000 件まで投稿オブジェクトを提供できる | CSV / JSON エクスポートは利用者本人による手動ダウンロード。回数制限により 1 日 50,000 件を大きく下回る | ✅ 対応 |
| 提供を受けた第三者も X の規約に従う | 利用規約 第4条に明記（エクスポートデータへの X 規約の適用、手元データの削除） | ✅ 対応 |
| X コンテンツで AI / 機械学習モデルを学習させない | 学習用途の機能はない | ✅ 対応 |

## **7.2 ニュース記事検索 API の規約（GNews / NewsData.io）**

利用規約の原文（https://gnews.io/terms 、https://newsdata.io/terms）を 2026-11-28 に確認した結果は次のとおり。

| 観点 | GNews API | NewsData.io | 本システムの対応 |
| :--- | :--- | :--- | :--- |
| 研究・教育目的での利用 | 無料プラン・教育向けアクセス（education access）は、個人・**学術（academic）**・評価などの非商用利用に限り可。商用利用は有料プランが必須 | 個人・業務目的での利用可 | 教育・研究目的（非商用）で利用する |
| 取得データの保存 | 「API コンテンツの全部または相当部分を体系的にダウンロード・保存し、競合サービスの構築・再配布・利用制限の回避に使うデータベースの作成」は禁止。アプリの性能のための合理的なキャッシュは可 | 制限の明記なし。データの共有・再許諾も利用者の責任で可 | 利用者の検索に応じた結果のみを、本人の研究と教員の指導のために保存する（体系的な収集・再配布はしない） |
| 再配布 | API へのアクセスの再配布・転売は書面の同意なしに不可 | 可（自己責任） | 利用規約で、記事の本文・要約の第三者への再配布を禁止 |
| 帰属表示 | 推奨（プランで指定がない限り必須ではない） | **必須**（「Powered by NewsData.io API」、https://newsdata.io へのリンク推奨） | `NewsAttribution` で表示 |
| その他 | API キーの共有・複数アカウントによる制限回避の禁止 | 複数アカウント・複数キーの禁止。著作物の複製に使わない | キーは Edge Function のみで保持。1 アカウントで運用 |

> 記事の著作権は各報道機関に帰属する。保存するのは見出し・要約・API が返す抜粋と URL にとどめ、記事全文の取得（スクレイピング）は行わない。
>
> 本番では GNews のアカデミック利用（非商用・1 日 1,000 リクエスト）を申請中である。承認時に提示される条件（1 回あたりの件数、ページング、帰属表示の要否など）を確認し、本節と 5.2 の設定値に反映すること。

### 7.3 Gemini API（Grounding with Google Search）— 廃止

追加利用規約（https://ai.google.dev/gemini-api/terms）では次の行為が禁止されており、本システムの用途（保存・コーディング・教員との共有）に適合しないため、v2.1 で廃止した。

* Grounded Results / Search Suggestions のキャッシュ・分析・学習
* Links のプログラムによる収集、Links による索引の作成、Links を用いた遷移先ページの特定（クロール・スクレイピング）
* プロンプトを送信した本人以外への表示、Search Suggestions を伴わない表示

旧実装で保存済みのデータ（`raw_metadata->>'source'` が `gemini_grounding` / `gemini_no_grounding`）は、マイグレーション `20261128100100` で削除する（8.5）。

---

# **8. 運用・デプロイ設計**

## **8.1 反映手順**

1. **マイグレーションの適用**: `supabase db push`（または SQL Editor で `20261128090000`・`20261128090100`・`20261128100000`・`20261128100100` を順に実行）。`20261128100100` は旧 Gemini 由来データを削除するため、**事前にバックアップを取得**する。
2. **Supabase Auth の設定**: Google 以外のログイン方法を無効にする。Site URL / Redirect URLs に本番 URL を登録する。
3. **ニュース記事検索 API**: GNews のアカデミック利用の承認後、API キーを管理者が手動でシークレット（`NEWS_API_KEY`）に登録する。
4. **Edge Function のデプロイ**: `supabase functions deploy search-proxy`、`supabase functions deploy x-compliance-sync`。
5. **シークレットの登録**: 6.3 の各値を `supabase secrets set` で登録する。不要になった `GEMINI_API_KEY` / `GEMINI_MODEL` は `supabase secrets unset` で削除する。
6. **フロントエンドのビルドと公開**: `npm run build` → 静的ホスティングへ配置する。

## **8.2 コンプライアンス同期の定期実行（pg_cron + pg_net）**

```sql
-- 共有シークレットを Vault に保存（初回のみ）
select vault.create_secret('<COMPLIANCE_CRON_SECRET と同じ値>', 'compliance_cron_secret');

-- 毎日 03:00 JST（= 18:00 UTC）に実行
select cron.schedule(
  'x-compliance-sync-daily',
  '0 18 * * *',
  $$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/x-compliance-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'compliance_cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
```

> X API は取得した投稿数に応じた従量課金のため、同期の費用は「保存済みの X 投稿数 ÷ 再確認間隔」に比例する。データが増えてきたら `COMPLIANCE_RECHECK_HOURS` を見直す。

## **8.3 教員アカウントの付与・解除**

```sql
-- 付与（対象者が一度サインインして profiles が作成された後に実行）
UPDATE public.profiles SET role = 'admin' WHERE lower(email) = lower('teacher@nua.ac.jp');
-- 解除
UPDATE public.profiles SET role = 'user'  WHERE lower(email) = lower('teacher@nua.ac.jp');
```

## **8.4 既存データへの影響**

* `@nua.ac.jp` 以外の既存アカウントは、マイグレーション適用後にデータへアクセスできなくなる（データは削除されない）。必要に応じてエクスポートの案内や削除を行う。

## **8.5 旧 Gemini 由来データの削除**

旧実装で保存された Gemini のグラウンディング結果は、規約上保存が認められないデータであるため削除する（決定事項）。マイグレーション `20261128100100_purge_gemini_grounding_results.sql` で、見出し・本文・URL・投稿者名・メタデータを消去し、削除済みの案内文に置き換える。行そのものと、学生のコード・考察メモ、教員のラベル・コメントは残す。

* 適用前に対象件数を確認する: `SELECT count(*) FROM public.scraped_items WHERE raw_metadata->>'source' IN ('gemini_grounding', 'gemini_no_grounding');`
* Cloudflare への移設では、この削除を適用した後のデータを JSON で手動エクスポートして移行する（移設設計書 8 章）。

## **8.6 外部 API の利用枠と取得件数の上限**

GNews のアカデミック利用は 1 日 1,000 リクエスト（全利用者の合計）。ニュース検索 1 回あたりのリクエスト数は「ニュースの割り当て件数 ÷ `NEWS_PAGE_SIZE`」の切り上げ（最大 `NEWS_MAX_PAGES`）となる。

| 利用者 | 1 回の検索（X とニュース両方） | 1 日の上限まで使った場合 |
| :--- | :--- | :--- |
| 学生（1 回 20 件） | ニュース 12 件 → 2 リクエスト | 100 件 ÷ 20 件 = 5 回 → 10 リクエスト |
| 教員（1 回 40 件） | ニュース 24 件 → 3 リクエスト | 500 件 ÷ 40 件 ≒ 13 回 → 39 リクエスト |

全員が上限まで使った場合、学生だけなら約 100 人/日で 1,000 リクエストに達する。利用状況は教員画面の API 利用状況で監視し、枠を超えそうな場合は上限値（環境変数）を下げる。

---

# **9. 既知の課題・今後の対応**

| # | 課題 | 対応方針 |
| :--- | :--- | :--- |
| 1 | GNews アカデミック利用の承認待ち | 承認後に条件（1 回の件数・ページング）を確認し、`NEWS_PAGE_SIZE` / `NEWS_MAX_PAGES` と 7.2 を更新する |
| 2 | 収集アイテムの登録をブラウザ側で行っている（捏造が可能、登録の途中で失敗すると不整合が残る） | `search-proxy` 側で `searches` / `scraped_items` を一括登録し、利用者の INSERT ポリシーを外す |
| 3 | 外部 API 呼び出しにタイムアウトがない | `AbortSignal.timeout()` を導入する |
| 4 | 管理者メールアドレスがマイグレーションに直書きされている | 設定テーブル等に移す |
| 5 | 画面の取得件数の選択肢（`src/lib/searchLimits.ts`）がサーバーの環境変数と別管理 | 上限値を変更する場合は両方を更新する（サーバー側で強制されるため、ずれても上限は超えない） |
| 6 | 既存コードの型エラー（`App.tsx` の `Search` 型）と lint エラー（`export.ts` の未使用引数） | 別途修正する |
| 7 | Bolt.new / Supabase への依存 | `docs/Cloudflare移設_システム設計書.md`（v1.1 で本版の内容を反映済み）に従って移設する |
