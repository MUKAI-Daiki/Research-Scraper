# **Research Scraper & Coding Studio — Cloudflare移設 システム設計書**

本ドキュメントは、Bolt.new および Bolt Database（Supabase）で構築されている「Research Scraper & Coding Studio」を、**Cloudflare（Workers + Static Assets + D1）へ集約し、既存データベースのデータを引き継いで移設する**ための基本設計・詳細設計書である。

## **文書情報**

| 項目 | 内容 |
| :--- | :--- |
| 版数 | 1.2 |
| 最終更新日 | 2026-11-30 |
| 前提となる現行設計 | `docs/Webスクレイピング・データ収集システム_システム設計書.md`（v2.2） |

### 改訂履歴

| 版数 | 日付 | 内容 |
| :--- | :--- | :--- |
| 1.0 | 2026-11-24 | 初版 |
| 1.1 | 2026-11-28 | 現行システム v2.2 の変更を反映。`@nua.ac.jp` ドメイン制限の必須化、教員アカウントへの共有範囲、ロール別の取得件数上限（学生: 1 回 20 件・1 日 100 件、教員・管理者: 1 回 40 件・1 日 500 件）、検索ソースを X とニュース（GNews アカデミック利用）に限定、Gemini の廃止、X コンテンツのコンプライアンス同期（Cron Trigger）、旧 Gemini 由来データの削除、データ移行を「旧システムからの JSON 手動エクスポート」に変更 |
| 1.2 | 2026-11-30 | セキュリティ・D1 実仕様検査の全指摘を反映。Google Workspace for Education 前提での `hd` クレーム検証・ID トークン検証・`__Host-` Cookie・`Cache-Control: no-store`・HTTP セキュリティヘッダ（`public/_headers`）・CSRF 欠落時拒否を明記。GNews API キーを `X-Api-Key` ヘッダ送信に変更。`d-mukai@nua.ac.jp` を最初から管理者として登録する `ensure-initial-admin.sql` を追加。D1 の 100 パラメータ/100 KB 上限対策、`DB.batch()` によるクォータ予約・応答取得、`try ... finally` 精算、`--location=apac`、Workers Observability（`redact_query_string: true`）、`wrangler types` 型生成、手動 X 同期 API（`POST /api/admin/compliance/sync`）、`Header.tsx` / `AuthUser` 改修、アカウント削除手順を反映 |

---

# **1. 文書概要・移設方針**

## **1.1 背景と目的**

1. **脱 Bolt.new**: 開発・ビルド・デプロイを Git リポジトリとローカル CLI ベースの標準的な運用に移す。
2. **脱 Supabase（Cloudflare への集約）**: フロントエンド配信、API、データベース、認証セッション、シークレット、定期実行を Cloudflare に統合し、管理先と課金先を一本化する。
3. **既存データの引き継ぎ**: 旧システムの全データ（旧 Gemini 由来データは削除済みの状態）を JSON で手動エクスポートし、Cloudflare D1 へ移行する。
4. **低コストで止まらない運用**: Supabase 無料プランの「7 日間アクセスがないと自動停止」を避け、Workers Paid（USD 5/月）以下で安定稼働させる。

## **1.2 移設の基本方針**

* **同一オリジン構成**: Vite + React の SPA と Hono の API（`/api/*`）を 1 つの Cloudflare Worker（Static Assets）から配信する。CORS 設定が不要になり、`wrangler deploy` 1 回でフロントとバックエンドを同時に更新できる。
* **D1（SQLite）化**: 既存の UUID（`profiles.id` など）をそのまま主キー・外部キーとして引き継ぐ。
* **Google Workspace for Education 限定とアカウント引き継ぎ**: 本システムは大学（`@nua.ac.jp`、Google Workspace for Education 管理下）専用とする。ID トークンの `hd` クレームおよびメールアドレス厳密一致を検証し、初回ログイン時に確認済みメールアドレスと移行済み `profiles.email` を照合して `google_sub` を紐付ける。
* **初期管理者の事前登録**: `d-mukai@nua.ac.jp` は初期登録 SQL（`ensure-initial-admin.sql`）および Secret `ADMIN_EMAILS` により、新規構築・データ移行のいずれにおいても最初から管理者権限（`role = 'admin'`）として登録・保証する。
* **現行仕様（v2.2）の維持**:
  * `@nua.ac.jp` アカウントのみ利用可（必須）
  * データの共有範囲は本人と教員アカウント（管理者を含む）のみ
  * ロール別の取得件数上限
  * 検索ソースは X とニュース記事（GNews）のみ
  * X 投稿のコンプライアンス同期（日次＋教員による手動即時同期）
  * 既存の画面・機能（検索、質的コーディング、CSV / JSON エクスポート、教員コンソール、ラベル・コメント、API 利用状況）

---

# **2. システムアーキテクチャ設計**

## **2.1 全体構成図**

```mermaid
flowchart TD
    Browser["ブラウザ (React SPA)"]
    Worker["Cloudflare Worker (Static Assets + Hono API)"]
    Assets["静的アセット (dist + public/_headers)"]
    MW["ミドルウェア (セッション・ドメイン・ロール・CSRF・ヘッダ)"]
    Api["REST API (/api/*)"]
    Exec["検索実行 (/api/searches/execute)"]
    ManualSync["手動 X 同期 (/api/admin/compliance/sync)"]
    Cron["Cron Trigger (毎日 03:00 JST)"]
    Sync["X コンプライアンス同期 (scheduled)"]
    D1[("Cloudflare D1 (SQLite / APAC)")]
    Google["Google OAuth 2.0 (Workspace hd=nua.ac.jp)"]
    XApi["X API v2"]
    GNews["GNews API (X-Api-Key ヘッダ認証)"]

    Browser -->|"静的ファイル"| Worker
    Browser -->|"/api/* (HttpOnly __Host-session Cookie)"| Worker
    Worker -->|"非 API パス"| Assets
    Worker -->|"/api/*"| MW
    MW --> Api
    MW --> Exec
    MW --> ManualSync
    Api <-->|"プリペアドステートメント"| D1
    Exec -->|"取得件数の予約・確定 / 結果一括保存 / 利用ログ"| D1
    Exec --> XApi
    Exec --> GNews
    MW <-->|"Authorization Code + PKCE"| Google
    Cron --> Sync
    ManualSync --> Sync
    Sync --> XApi
    Sync -->|"DB.batch で削除・更新"| D1
```

## **2.2 技術スタック比較（現行 → 移設後）**

| レイヤー | 現行（v2.2） | 移設後 | 補足 |
| :--- | :--- | :--- | :--- |
| フロント配信 | Bolt Hosting | **Cloudflare Workers（Static Assets）** | API と同一オリジン。`public/_headers` でセキュリティヘッダ付与 |
| API | PostgREST（ブラウザから DB を直接操作）+ Edge Functions（Deno） | **Workers + Hono + Zod** | DB 操作はすべて API 経由。`wrangler types` で型生成 |
| データベース | Supabase PostgreSQL | **Cloudflare D1（SQLite, `--location=apac`）** | 自動停止なし |
| 認証 | Supabase Auth（Google OAuth） | **Worker 内で Google OAuth 2.0（PKCE + ID Token 検証）+ D1 `sessions`** | `__Host-session` HttpOnly Cookie |
| 認可 | RLS（PERMISSIVE + RESTRICTIVE） | **ミドルウェア + 各ハンドラの所有者チェック** | 4.4 の対照表で 1 対 1 に移植 |
| ドメイン制限 | 4 層（画面 / auth トリガー / RLS / Edge Function） | **3 層（画面 / OAuth `hd` + メール検証 / 全 API ミドルウェア）** | 4.2（Google Workspace for Education 前提） |
| 取得件数の上限 | `consume_search_quota()`（advisory lock） | **D1 `DB.batch` による原子的予約・`try ... finally` 精算** | 3.4 |
| X 同期の実行 | pg_cron + pg_net → Edge Function | **Cron Trigger（`scheduled`）＋ 教員手動 API** | 24 時間以内の削除要請にも対応 |
| 開発・デプロイ | Bolt.new | **GitHub + ローカル + Wrangler** | |

## **2.3 ディレクトリ構成案**

```text
Research-Scraper/
├── docs/
├── migrations/                       # D1 マイグレーション
│   └── 0001_initial_schema.sql
├── public/
│   └── _headers                      # 静的アセット向けセキュリティヘッダ・CSP
├── scripts/
│   ├── convert-supabase-json.ts      # 旧システムの JSON → D1 投入用 SQL 変換
│   └── ensure-initial-admin.sql      # d-mukai@nua.ac.jp 初期管理者登録・昇格 SQL
├── src/                              # フロントエンド（React）
│   ├── lib/api.ts                    # fetch ラッパー（supabase.ts を置き換え）
│   ├── lib/authDomain.ts             # 画面用のドメイン判定（現行と同じ）
│   └── ...
├── worker/                           # バックエンド（Cloudflare Workers）
│   ├── index.ts                      # Hono エントリ + scheduled ハンドラ
│   ├── middleware/
│   │   ├── headers.ts                # Cache-Control: no-store + セキュリティヘッダ
│   │   ├── session.ts                # セッション検証・ドメイン再検証
│   │   ├── roles.ts                  # requireAuth / requireAdmin
│   │   └── csrf.ts                   # Origin / Referer / Sec-Fetch-Site 検証
│   ├── routes/
│   │   ├── auth.ts
│   │   ├── searches.ts
│   │   ├── codes.ts
│   │   ├── codings.ts
│   │   └── admin.ts
│   ├── services/
│   │   ├── quota.ts                  # 取得件数の予約・確定
│   │   ├── xSearch.ts                # X API v2
│   │   ├── newsSearch.ts             # GNews（予備: NewsData.io）
│   │   └── xCompliance.ts            # X コンプライアンス同期
│   └── lib/
│       └── searchLimits.ts           # ロール別上限（環境変数から算出）
├── worker-configuration.d.ts         # `wrangler types` により自動生成（Env 手書き廃止）
├── wrangler.jsonc
└── package.json
```

---

# **3. データベース設計（Cloudflare D1 / SQLite）**

## **3.1 PostgreSQL → D1 の型・機能の対応**

| 項目 | PostgreSQL（現行） | D1（移設後） | ルール |
| :--- | :--- | :--- | :--- |
| UUID | `uuid` | `TEXT PRIMARY KEY` | 既存の値を保持。新規は `crypto.randomUUID()` |
| 文字列配列 | `text[]` | `TEXT`（JSON 配列） | `CHECK (json_valid(...))` |
| JSONB | `jsonb` | `TEXT`（JSON オブジェクト） | API で `JSON.parse` して返す |
| 日時 | `timestamptz` | `TEXT`（ISO 8601 UTC、`YYYY-MM-DDTHH:MM:SS.sssZ`） | 文字列の大小比較で時系列判定できる形式に統一 |
| ユーザー参照 | `auth.users(id)` | `profiles(id)` | `profiles` を全テーブルの親にする |
| 外部キー | 有効 | **D1 は既定で外部キー制約を強制** | 移行時は親子順投入（8.2 / 8.5） |
| クエリ制約 | — | **1 クエリ最大 100 パラメータ・1 文最大 100 KB** | バッチ保存や移行時は 1 行 1 文で実行（5.2 / 8.4） |
| RLS | あり | なし | API 層で認可（4.4） |
| advisory lock | あり | なし | D1 は書き込みが直列処理されるため、単一 SQL + `DB.batch` で予約と合計取得を行う（3.4） |

## **3.2 ER 図**

```mermaid
erDiagram
    profiles ||--o{ sessions : "has"
    profiles ||--o{ searches : "owns"
    profiles ||--o{ scraped_items : "owns"
    profiles ||--o{ qualitative_codes : "owns"
    profiles ||--o{ item_codings : "owns"
    profiles ||--o{ api_usage_logs : "triggers"
    profiles ||--o{ search_quota_events : "consumes"
    profiles ||--o{ admin_labels : "creates"
    profiles ||--o{ admin_comments : "creates"
    searches ||--o{ scraped_items : "contains"
    scraped_items ||--o{ item_codings : "tagged_with"
    qualitative_codes ||--o{ item_codings : "applied_to"
    scraped_items ||--o{ admin_labels : "receives"
    scraped_items ||--o{ admin_comments : "receives"

    profiles {
        TEXT id PK
        TEXT google_sub UK
        TEXT email UK
        TEXT role
    }
    sessions {
        TEXT token_hash PK
        TEXT user_id FK
        TEXT expires_at
    }
    searches {
        TEXT id PK
        TEXT user_id FK
        TEXT selected_sources
        INTEGER total_results
    }
    scraped_items {
        TEXT id PK
        TEXT search_id FK
        TEXT user_id FK
        TEXT source_type
        TEXT content_removed_at
        TEXT compliance_checked_at
    }
    qualitative_codes {
        TEXT id PK
        TEXT user_id FK
        TEXT name
    }
    item_codings {
        TEXT id PK
        TEXT item_id FK
        TEXT code_id FK
        TEXT user_id FK
        TEXT memo
    }
    api_usage_logs {
        TEXT id PK
        TEXT user_id FK
        TEXT api_type
        INTEGER result_count
    }
    search_quota_events {
        TEXT id PK
        TEXT user_id FK
        INTEGER item_count
        TEXT created_at
    }
    admin_labels {
        TEXT id PK
        TEXT item_id FK
        TEXT admin_user_id FK
    }
    admin_comments {
        TEXT id PK
        TEXT item_id FK
        TEXT admin_user_id FK
    }
```

## **3.3 テーブル定義（`migrations/0001_initial_schema.sql`）**

```sql
-- 1. プロフィール・ロール（role = 'admin' が教員アカウント）
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE,                       -- 移行・事前登録直後は NULL。初回ログインで紐付け
  email TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- メールアドレスの重複登録を防ぎ、アカウント引き継ぎを一意に保つ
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
--    新規に保存できる source_type は 'twitter' / 'news'（API で強制）。
--    'blog' / 'web' は旧 Gemini 由来の過去データ（本文は削除済み）の受け入れ用。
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
  content_removed_at TEXT,                      -- 規約に基づき本文を削除した日時
  compliance_checked_at TEXT                    -- X API で最後に現状確認した日時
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
```

### 初期管理者登録 SQL（`scripts/ensure-initial-admin.sql`）

`d-mukai@nua.ac.jp` を最初から管理者権限（`role = 'admin'`）として登録する。既存 DB 移行で既に同メールの行が投入済みであれば、**元の UUID（`id`）と `google_sub` 等を保持したまま `role = 'admin'` に更新**し、未存在時（新規構築・クリーン環境）は固定の初期 UUID で新規登録する。

```sql
-- 1. 既に移行済みデータ等に行がある場合は既存 UUID を保持して admin に設定
UPDATE profiles
SET role = 'admin',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE lower(email) = 'd-mukai@nua.ac.jp';

-- 2. 未登録の場合（新規環境）は最初から管理者として登録（初回 Google ログイン時に google_sub を紐付け）
INSERT INTO profiles (id, google_sub, email, display_name, avatar_url, role)
SELECT
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  NULL,
  'd-mukai@nua.ac.jp',
  '',
  '',
  'admin'
WHERE NOT EXISTS (
  SELECT 1 FROM profiles WHERE lower(email) = 'd-mukai@nua.ac.jp'
);
```

> マイグレーション（`0001_initial_schema.sql`）自体には含めず、**データ移行（8.5）の後**、および**新規開発環境の初期構築時（10 章 Phase 1）**に `wrangler d1 execute` で実行する。これにより、移行データ中の `d-mukai@nua.ac.jp` の元 UUID と衝突することを防ぐ。

## **3.4 取得件数の予約・確定（`worker/services/quota.ts`）**

現行の `consume_search_quota()` / `settle_search_quota()` を D1 で再現する。D1 は単一プライマリで書き込みを直列処理するため、`DB.batch([reserveStmt, sumStmt])` を用いれば **判定・記録・予約後の当日累計取得** が 1 トランザクション内で原子的に完了する。

```sql
-- ステートメント 1（予約）:
--   ?1 = 新しいイベント ID, ?2 = user_id, ?3 = 要求件数, ?4 = 1 日の上限,
--   ?5 = 本日 0:00（日本時間）を UTC にした ISO 文字列, ?6 = 現在時刻（ISO）
INSERT INTO search_quota_events (id, user_id, item_count, created_at)
SELECT ?1, ?2,
       MIN(?3, ?4 - COALESCE((SELECT SUM(item_count) FROM search_quota_events
                              WHERE user_id = ?2 AND created_at >= ?5), 0)),
       ?6
WHERE ?4 - COALESCE((SELECT SUM(item_count) FROM search_quota_events
                     WHERE user_id = ?2 AND created_at >= ?5), 0) > 0
RETURNING item_count AS granted;

-- ステートメント 2（同一 DB.batch 内で予約後の当日合計を取得）:
--   ?1 = user_id, ?2 = 本日 0:00（日本時間）を UTC にした ISO 文字列
SELECT COALESCE(SUM(item_count), 0) AS daily_used
FROM search_quota_events
WHERE user_id = ?1 AND created_at >= ?2;
```

* `reserveStmt` の結果が空なら上限到達（`429`）。行が返れば `granted` と `sumStmt` の `daily_used` が同時実行によるズレなく取得できる。
* **例外・タイムアウト時の精算保証**: 予約取得後は `try ... finally` で囲み、正常終了時は実保存件数（`savedCount`）、外部 API や保存処理で例外・タイムアウトが発生した場合は `0` を渡して確定（減額のみ）を実行する。これにより失敗した検索で 1 日枠が消費されたままにならない。

```sql
-- 確定（減額のみ）: ?1 = 実保存件数（失敗時は 0）, ?2 = イベント ID
UPDATE search_quota_events SET item_count = MIN(item_count, MAX(?1, 0)) WHERE id = ?2;
```

* 「本日 0:00（日本時間）」は Worker で計算する（日本時間の日付の 00:00 は前日 15:00 UTC）。
* 古い台帳（例: 90 日より前）は Cron Trigger で削除する。

## **3.5 集計クエリ（旧ビューの代替）**

教員専用 API `GET /api/admin/usage` の中でのみ実行する。日別集計は取得件数上限（3.4）と同じ **日本時間（JST: `+9 hours`）基準** に統一する。

```sql
-- api_usage_summary 相当
SELECT api_type, COUNT(*) AS total_calls,
       COALESCE(SUM(result_count), 0) AS total_results, MAX(created_at) AS last_used
FROM api_usage_logs GROUP BY api_type;

-- api_usage_daily 相当（日本時間の日付、直近 30 行）
SELECT substr(datetime(created_at, '+9 hours'), 1, 10) AS day, api_type,
       COUNT(*) AS calls, COALESCE(SUM(result_count), 0) AS results
FROM api_usage_logs
GROUP BY substr(datetime(created_at, '+9 hours'), 1, 10), api_type
ORDER BY day DESC, api_type ASC
LIMIT 30;
```

---

# **4. 認証・認可・セキュリティ設計**

## **4.1 Google OAuth 2.0 のシーケンス**

```mermaid
sequenceDiagram
    actor User as "ユーザー"
    participant W as "Worker (/api/auth/*)"
    participant G as "Google OAuth 2.0"
    participant D as "D1"

    User->>W: GET /api/auth/google
    Note over W: state, nonce, PKCE code_verifier を生成し<br/>短命 HttpOnly Cookie (__Host-oauth_state) に保存（TTL 10分）
    W-->>User: 302 Google 認可画面へ（hd=nua.ac.jp, prompt=select_account, nonce）
    User->>G: 大学 Workspace アカウントで同意
    G-->>User: 302 /api/auth/google/callback?code&state
    User->>W: GET /api/auth/google/callback
    Note over W: Cookie の state を timingSafeEqual で検証し<br/>Cookie を Max-Age=0 で即時破棄
    W->>G: POST https://oauth2.googleapis.com/token (code + code_verifier)
    G-->>W: id_token (iss, aud, exp, nonce, sub, email, email_verified, hd, name, picture)
    Note over W: ID Token の iss/aud/exp/nonce 検証 ＋<br/>email_verified = true ＋ hd = nua.ac.jp ＋ email 完全一致検証
    W->>D: google_sub で profiles を検索
    alt 一致
        D-->>W: 既存プロフィール
    else 未一致
        W->>D: lower(email) で移行済み・事前登録プロフィールを検索
        alt 一致（移行ユーザー / 初期管理者）
            W->>D: WHERE id = ? AND google_sub IS NULL で紐付け更新（id・role は維持）
        else 新規
            W->>D: 新しい UUID で作成（ADMIN_EMAILS に含まれれば admin）
        end
    end
    Note over W: 32 バイト乱数トークン生成 → SHA-256 を sessions に保存
    W-->>User: Set-Cookie (__Host-session; HttpOnly; Secure; SameSite=Lax) + 302 "/"
```

### ID トークンと一時 Cookie の検証仕様

* **一時 Cookie（`__Host-oauth_state`）の検証と破棄**:
  * コールバック受信時、Cookie に格納した `state` とクエリの `state` を **SHA-256 ハッシュ化した上で `crypto.subtle.timingSafeEqual()` により定数時間比較**する。
  * 検証成功・失敗にかかわらず、レスポンスで `Max-Age=0` を返して一時 Cookie を即座に破棄する。
* **ID トークン検証（Google トークンエンドポイントからの TLS 直応答をデコード＋クレーム検証）**:
  1. `iss`: `'https://accounts.google.com'` または `'accounts.google.com'` であること。
  2. `aud`: `env.GOOGLE_CLIENT_ID` と完全一致すること。
  3. `exp`: 現在 UNIX 時刻より未来であること。
  4. `nonce`: 一時 Cookie 内の `nonce` と一致すること。
  5. `email_verified`: `true` であること。
  6. `hd`: 4.2 のとおり `ALLOWED_EMAIL_DOMAIN` と一致すること。

## **4.2 ドメイン制限（`@nua.ac.jp`・Google Workspace for Education 必須）**

大学の `@nua.ac.jp` アカウントが **Google Workspace for Education 管理下** であることを前提に、以下の 3 層で強制する。

| 層 | 実装 | 役割 |
| :--- | :--- | :--- |
| ① 画面 | Google 認可 URL に `hd=nua.ac.jp`・`prompt=select_account`。ログイン画面に「`@nua.ac.jp` のみ利用可」を表示し、拒否時はエラーを表示 | UX（アカウント選択誘導） |
| ② OAuth コールバック | ① ID トークンの `email_verified === true`、② **`hd` クレームが `ALLOWED_EMAIL_DOMAIN` と大文字小文字無視で一致**、③ メールアドレスが `ALLOWED_EMAIL_DOMAIN` と厳密一致、のすべてを満たさなければ拒否 | Google Workspace 外・個人作成アカウント・サブドメインの遮断 |
| ③ 全 API | セッション検証時に `profiles.email` が許可ドメインであることを毎回確認する。不一致なら `403` を返し、セッションを削除 | 既存のドメイン外アカウントの遮断 |

* **メールアドレス判定の実装ルール**: 環境変数 `ALLOWED_EMAIL_DOMAIN` を正規表現に展開すると `.` のエスケープ漏れによる誤マッチが起きやすいため、正規表現ではなく以下の厳密比較を使用する。
  ```ts
  function isAllowedDomainEmail(email: string, allowedDomain: string): boolean {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return false;
    const parts = trimmed.split("@");
    return parts.length === 2 && parts[0].length > 0 && parts[1] === allowedDomain.toLowerCase();
  }
  ```

## **4.3 アカウント引き継ぎ・初期管理者・セッション**

1. **移行ユーザーおよび事前登録管理者の紐付け**:
   * 移行直後の `profiles`（および初期登録された `d-mukai@nua.ac.jp`）は `google_sub` が `NULL`。
   * 初回ログイン時、`lower(email)` 一致で行を特定し、**`UPDATE profiles SET google_sub = ?, display_name = ?, avatar_url = ?, updated_at = ? WHERE id = ? AND google_sub IS NULL`** を実行し、更新行数が 1 行であることを確認する（同時ログイン競合や別 `sub` による上書きを防止）。これにより全テーブルの `user_id`（UUID）と引き継いだ `role` が維持される。
2. **教員（管理者）の判定と初期登録**:
   * `d-mukai@nua.ac.jp` は 3.3 の `ensure-initial-admin.sql` により最初から `profiles` に `role = 'admin'` として登録される。
   * あわせて Secret `ADMIN_EMAILS` にも `d-mukai@nua.ac.jp` を設定し、万一 `profiles` に該当行がない状態からの新規登録時にも自動で `admin` が付与される二重保証とする。
   * その他の教員の追加・解除は `wrangler d1 execute` で `profiles.role` を更新する。
3. **セッション Cookie 仕様**:
   * 32 バイトの暗号学的乱数トークン（`crypto.getRandomValues`）を生成し、D1 `sessions` テーブルには SHA-256 ハッシュ（`token_hash`）のみを保存する。
   * 本番 HTTPS（`env.APP_ORIGIN.startsWith('https://')`）では Cookie 名に **`__Host-session`**（`Domain` 属性なし、`HttpOnly; Secure; SameSite=Lax; Path=/`）を使用し、同一組織ドメイン内の他サブドメインからの Cookie 注入を防ぐ。ローカル HTTP 開発時のみ `Secure` 属性と `__Host-` プレフィックスを外す（OAuth 一時 Cookie も同様に `__Host-oauth_state` を使用）。
   * 有効期限は 14 日とし、残りが 7 日未満になったら延長する。期限切れセッションは Cron Trigger で削除する。

## **4.4 認可ルール（現行 RLS → API 層）**

| テーブル | 操作 | 現行（RLS） | 移設後（API 層） |
| :--- | :--- | :--- | :--- |
| 全テーブル | 全操作 | RESTRICTIVE: JWT の email が許可ドメイン | ミドルウェアで許可ドメインを毎回検証（4.2 ③） |
| `profiles` | SELECT | 本人 or 教員 | 本人は `/api/auth/me`。一覧は `requireAdmin` |
| `profiles` | UPDATE | `role` 列は更新不可 | 利用者向けの更新 API を設けない |
| `searches` | SELECT | 本人 or 教員 | 一般: `WHERE user_id = ?`。教員: `/api/admin/*` |
| `searches` / `scraped_items` | INSERT | 本人、かつ親の `searches` が本人のもの | **検索実行 API がサーバー側で一括作成**。利用者は直接作成できない（現行の課題「収集データの捏造」も解消） |
| `qualitative_codes` | INSERT / DELETE | 本人 | `user_id` はセッションから設定。削除は `WHERE id = ? AND user_id = ?` |
| `item_codings` | INSERT / UPDATE | 本人、かつ `item_id`・`code_id` が両方とも本人のもの | 事前に両方の所有者を検証。`UNIQUE` 違反は `409` |
| `item_codings` | DELETE | 本人 | `WHERE id = ? AND user_id = ?` |
| `api_usage_logs` | SELECT | 教員のみ | `requireAdmin` の `/api/admin/usage` のみ |
| `search_quota_events` | 書き込み | service_role の関数のみ | 検索実行 API 内の `quota.ts` のみ |
| `admin_labels` / `admin_comments` | SELECT | 教員 or 対象アイテムの所有者 | 教員 API、または `scraped_items.user_id = 本人` の場合のみ |
| `admin_labels` / `admin_comments` | INSERT | 教員 | `requireAdmin`。`admin_user_id` はセッションから設定 |
| `admin_labels` / `admin_comments` | DELETE | 教員かつ作成者本人 | `requireAdmin` かつ `WHERE id = ? AND admin_user_id = ?` |

> 教員には学生データの作成・更新・削除の権限を与えない（現行と同じ）。

## **4.5 その他の対策（CSRF・キャッシュ制御・セキュリティヘッダ）**

* **CSRF 対策**:
  * `SameSite=Lax` Cookie に加え、状態変更メソッド（`POST`, `PUT`, `PATCH`, `DELETE`）の `/api/*` リクエストに対し以下を強制する：
    1. `Origin`（なければ `Referer` のオリジン部）が `env.APP_ORIGIN` と一致すること。**`Origin` と `Referer` の両方が欠落している場合も `403` で拒否する**。
    2. `Sec-Fetch-Site` ヘッダが存在する場合は `'same-origin'` 以外を `403` で拒否する。
    3. ボディを持つ JSON API（`/api/auth/logout` を除く）は `Content-Type: application/json` を検証する。
* **共有 PC 対策（キャッシュ禁止）**:
  * 大学の演習室などの共有 PC で別利用者にデータが残るのを防ぐため、`worker/middleware/headers.ts` で **すべての `/api/*` レスポンスに `Cache-Control: no-store`（および `Pragma: no-cache`）を付与**する。
* **HTTP セキュリティヘッダ**:
  * API 応答（`headers.ts`）および静的アセット（`public/_headers` — `run_worker_first` 対象外の HTML/JS/CSS は Worker を通らないため必須）に以下を付与する：
    * `X-Content-Type-Options: nosniff`
    * `X-Frame-Options: DENY`
    * `Referrer-Policy: strict-origin-when-cross-origin`
    * `Strict-Transport-Security: max-age=31536000; includeSubDomains`（HTTPS 環境）
    * `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://*.googleusercontent.com data:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`
* **SQL インジェクション**: すべて `prepare().bind()` を使う。
* **XSS**: React の自動エスケープ、外部 URL は `http` / `https` のみリンク化（現行の `safeExternalUrl`）。Cookie は HttpOnly のため、スクリプトからトークンを読めない。
* **CSV インジェクション**: 現行の `src/utils/export.ts` を維持する。
* **エラー情報**: 外部 API の詳細はログのみに出し、利用者にはメッセージとエラーコードだけを返す。

---

# **5. API インターフェース設計**

## **5.1 エンドポイント一覧**

| 分類 | Method & Path | 認可 | 概要 | 現行の対応箇所 |
| :--- | :--- | :--- | :--- | :--- |
| 認証 | `GET /api/auth/google` | 公開 | Google 認可画面へリダイレクト | `signInWithGoogle` |
| 認証 | `GET /api/auth/google/callback` | 公開 | 検証・アカウント解決・セッション発行。ドメイン/Workspace 不一致は `/#/?auth_error=domain` へ戻す | Supabase Auth のコールバック |
| 認証 | `GET /api/auth/me` | 公開 | ログイン中のユーザー、ロール、**取得件数の上限と本日の使用量**（未ログインは `{ user: null }`） | `onAuthStateChange` + `fetchRole` |
| 認証 | `POST /api/auth/logout` | 公開（CSRF 検証あり） | セッション削除と Cookie の消去（**未ログイン・セッション切れ時もエラーにせず Cookie を消去して `200` を返す**） | `signOut` |
| 検索 | `POST /api/searches/execute` | 要ログイン | 取得件数の予約 → 外部 API 検索 → `searches`・`scraped_items`・`api_usage_logs` を一括保存 → 予約の確定 | `executeSearch` + `handleSearch` |
| 検索 | `GET /api/searches` | 要ログイン | 本人の検索履歴 | `loadSearches` |
| 検索 | `GET /api/searches/:id/items` | 要ログイン | 検索のアイテム一覧（所有者を検証） | `loadItemsForSearch` |
| 検索 | `GET /api/searches/:id/codings` | 要ログイン | アイテムのコーディング（コード情報を結合） | `loadCodings` |
| 検索 | `GET /api/searches/:id/feedback` | 要ログイン | アイテムへの教員ラベル・コメント | `loadAdminFeedback` |
| コード | `GET` / `POST /api/codes`、`DELETE /api/codes/:id` | 要ログイン | 質的コードの一覧・作成・削除 | `loadCodes` ほか |
| コーディング | `POST /api/codings`、`PATCH` / `DELETE /api/codings/:id` | 要ログイン | 付与・メモ更新・解除 | `handleToggleCode` / `handleSaveMemo` |
| 教員 | `GET /api/admin/users` | 教員 | 全ユーザー一覧 | `AdminConsole.loadUsers` |
| 教員 | `GET /api/admin/usage` | 教員 | API 利用状況（累計・JST 日別） | `AdminConsole.loadStats` |
| 教員 | `GET /api/admin/users/:userId/overview` | 教員 | 対象者の `{ searches, codes, codings }`（各 coding に `code: { name, color_hex }`・`item: { title, content }` を結合して返却） | `UserDetailView.loadData` |
| 教員 | `GET /api/admin/users/:userId/searches/:searchId/items` | 教員 | `{ items, adminLabels, adminComments }` を返却（`UserDetailView` 既存の配列・マップへそのまま反映） | `loadSearchItems` + `loadAdminFeedback` |
| 教員 | `POST /api/admin/labels`、`DELETE /api/admin/labels/:id` | 教員 | ラベルの付与・削除 | `handleAddLabel` ほか |
| 教員 | `POST /api/admin/comments`、`DELETE /api/admin/comments/:id` | 教員 | コメントの投稿・削除 | `handleAddComment` ほか |
| 教員 | `POST /api/admin/compliance/sync` | 教員 | **X コンプライアンス同期の手動即時実行**（任意で `{ tweet_ids?: string[] }` を受け取り、削除要請時の 24 時間以内対応に使用） | 新規（Cron 補完用） |

## **5.2 `POST /api/searches/execute` の処理**

1. **入力検証（Zod）**:
   * `query_and` / `query_or` / `query_not`: それぞれ最大 20 要素、各語最大 100 文字（トリム後空文字を除外）。`query_and` と `query_or` の両方が空なら検索せず空結果を返す。
   * `selected_sources`: `'twitter'` / `'news'` のみ（それ以外は `400`、未指定は両方）。
2. **上限決定**: ロールを `profiles.role` から判定し、上限を決める（6.4）。`limit` は 1 回あたりの上限に丸める。
3. **取得件数の予約**: `DB.batch([reserveStmt, sumStmt])` で予約する（3.4）。行が返らなければ `429`。残り枠が要求より少なければ残り枠の範囲で許可し、`warnings` で通知する。
4. **並列検索（`try ... finally` で保護）**:
   * X に 40%、ニュースに 60% を割り当て、各 `fetch` に **`AbortSignal.timeout(15000)`**（15 秒）を設定して並列検索する。
   * 片方が失敗しても、もう片方の結果は返し、失敗を `warnings` で通知する。
   * **両方が失敗した場合（または選択した単一ソースが失敗して 0 件だった場合）** は空の `searches` レコードを DB に残さず **`502 Bad Gateway`**（`UPSTREAM_ERROR`）を返し、`finally` で予約を `0` に確定する。
5. **D1 一括保存（100 パラメータ上限対策）**:
   * D1 は 1 クエリあたり最大 100 バインドパラメータの制限があるため、`scraped_items` を 1 本のマルチ行 `INSERT` にまとめてはならない（40 件 × 11 列 = 440 パラメータで失敗する）。
   * `searches` の `INSERT`（1 本）＋ `scraped_items` の **1 行 1 `prepare().bind(...)`**（最大 40 本）＋ `api_usage_logs` の `INSERT`（最大 2 本）を 1 つの `env.DB.batch([...])` に並べて原子的に保存する（`DB.batch()` 全体で 1 トランザクション・1 クエリ扱い）。
6. **予約確定（`finally`）**: `finally` ブロックで実保存件数（失敗時は `0`）を `settle` する。
7. **応答**: `{ search, items, quota: { daily_used, daily_limit, max_per_search, granted }, warnings }`（`daily_used` は実保存件数との差分で補正）。

## **5.3 エラー形式**

```json
{ "error": { "code": "QUOTA_EXCEEDED", "message": "本日の取得件数の上限（100件）に達しました" } }
```

| ステータス | 主なコード | 用途 |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` / `UNSUPPORTED_SOURCE` | 入力の不備、文字数・語数超過、対応していないソース |
| `401` | `UNAUTHENTICATED` | 未ログイン・セッション切れ |
| `403` | `DOMAIN_NOT_ALLOWED` / `FORBIDDEN` / `CSRF` | ドメイン・Workspace 外、権限なし、CSRF 検証失敗 |
| `404` | `NOT_FOUND` | 対象なし（他人のリソースも存在を明かさず 404） |
| `409` | `CONFLICT` | 一意制約違反 |
| `429` | `QUOTA_EXCEEDED` | 1 日の取得件数の上限に到達 |
| `500` | `INTERNAL_ERROR` / `QUOTA_CHECK_FAILED` | サーバー内部の失敗（取得件数の確認失敗時も検索は拒否） |
| `502` | `UPSTREAM_ERROR` | 外部 API（X / GNews）がすべて失敗した場合 |

---

# **6. 外部 API 連携・定期処理**

## **6.1 X API v2（Recent Search）**

* 現行の `search-proxy` と同じ仕様で `worker/services/xSearch.ts` に移植する（`AbortSignal.timeout(15000)` 付与）。
* **クエリ構築とサニタイズ**: 制御文字を除去し、キーワード中に検索演算子として解釈され得る空白・括弧・コロン（`from:` 等）が含まれる場合はダブルクォートで囲んでリテラル語として扱う（キーワード内の `"` は除去）。AND はスペース区切り、OR は `(A OR B)`、NOT は `-word`、`-is:retweet` を付与し、512 文字以内に切り詰める。
* **`max_results` の仕様と課金上の注意**: X API v2 の `max_results` は最小値が `10` のため、10〜100 に丸める。そのため **1 日の残り枠が 1〜9 件の状態で X 検索を実行すると、X API 側では最小 10 件分が取得・課金される**（システム上は残り枠件数までを切り出して保存・返却する）。この挙動を仕様として許容する。

## **6.2 ニュース記事検索 API（GNews アカデミック利用）**

* **採用**: GNews API のアカデミック利用（非商用、1 日 1,000 リクエスト。申請中）。予備として NewsData.io にも切り替えられる実装を移植する（`NEWS_PROVIDER`）。
* **エンドポイント**: `GET https://gnews.io/api/v4/search`（`q`, `lang=ja`, `country=jp`, `max`, `sortby=publishedAt`, `page`）。各 `fetch` に `AbortSignal.timeout(15000)` を付与。
* **認証（ヘッダ送信）**: **API キーは URL クエリ（`apikey=`）に載せず、HTTP ヘッダ `X-Api-Key` で送信する**（予備の NewsData.io は `X-ACCESS-KEY` ヘッダを使用）。これにより、Workers Traces やネットワークログへのキー露出を完全に防ぐ。
* **クエリ**: 各キーワードをダブルクォートで囲み、`"A" AND "B" AND ("C" OR "D") NOT "E"` の形にする（GNews は 200 文字以内）。
* **ページング**: 1 ページ = 1 リクエスト。`NEWS_PAGE_SIZE` × `NEWS_MAX_PAGES`（既定 10 × 3）が上限で、必要件数に達したら止める。2 ページ目以降が失敗した場合は取得済みの結果を返す。
* **保存内容**: 見出し・要約・API が返す抜粋・URL・媒体名・公開日時。`raw_metadata` に `provider`, `article_id`, `source_name`, `source_url`, `language`。記事全文の取得（スクレイピング）は行わない。
* **規約**: GNews の利用規約（https://gnews.io/terms）では、無料・教育向けのアクセスは学術を含む非商用利用に限られ、競合サービスの構築・再配布・利用制限の回避を目的とした体系的な保存は禁止されている。本システムは利用者の検索結果のみを、本人の研究と教員の指導のために保存する。帰属表示は推奨（NewsData.io に切り替えた場合は「Powered by NewsData.io API」の表示が必須で、`NewsAttribution` を移植する）。承認時の条件は現行設計書 7.2 と同様に確認する。

## **6.3 X コンテンツのコンプライアンス同期（Cron Trigger + 手動即時同期）**

* X 開発者ポリシーでは、保存した X コンテンツを X 上の現状と一致させる必要がある（削除・変更があれば合理的に可能な限り速やかに、要請を受けた場合は 24 時間以内に削除・更新）。
* **定期実行（Cron Trigger）**: `wrangler.jsonc` の `triggers.crons` に `"0 18 * * *"`（毎日 03:00 JST）を設定し、Worker の `scheduled` ハンドラで実行する。
* **手動即時実行（24 時間以内対応用）**: X や投稿者本人から削除要請を受けた際、次の 03:00 JST を待たずに即時対応できるよう、教員専用エンドポイント **`POST /api/admin/compliance/sync`**（`requireAdmin` 保護、任意の `tweet_ids` 指定可）を用意する。
* **処理内容（`worker/services/xCompliance.ts`）**:
  * `compliance_checked_at` が `COMPLIANCE_RECHECK_HOURS`（既定 24 時間）より古い X 投稿（または指定された `tweet_ids`）を、最大 `COMPLIANCE_MAX_PER_RUN` 件（既定 1,000）まで `GET /2/tweets?ids=`（`AbortSignal.timeout(15000)`）で 100 件ずつ確認する。
  * **100 件バッチごとに D1 の `UPDATE` を `env.DB.batch()` でまとめて実行する**（1 ツイートずつの逐次更新によるサブリクエスト消費を回避）。
  * 取得できない投稿は、見出し・本文・投稿者名・メタデータを消去して案内文に置き換え、`content_removed_at` を記録する。編集された投稿は最新版に更新する。行は削除しない（学生のコード・メモを残す）。X API が `429` を返したら中断し、次回に再開する。
  * なお、1,000 件/日の同期を安定して回すには **Workers Paid プラン（サブリクエスト上限 1,000 回/実行）が前提** となる（Free プランで一時運用する場合は `COMPLIANCE_MAX_PER_RUN` を 500 件程度に抑える）。
* 同じ Cron Trigger で、期限切れセッション（`expires_at < now`）と 90 日以上前の `search_quota_events` も削除する。

## **6.4 ロール別の取得件数上限**

| ロール | 1 回あたり | 1 日あたり（日本時間） | 環境変数 |
| :--- | :---: | :---: | :--- |
| 学生（`user`） | 20 件 | 100 件 | `STUDENT_MAX_PER_SEARCH` / `STUDENT_DAILY_ITEM_LIMIT` |
| 教員・管理者（`admin`） | 40 件 | 500 件 | `TEACHER_MAX_PER_SEARCH` / `TEACHER_DAILY_ITEM_LIMIT` |

* 上限は `GET /api/auth/me` で画面に返し、取得件数の選択肢（学生: 10 / 20、教員: 10 / 20 / 40）と残り件数の表示に使う。現行では画面側（`src/lib/searchLimits.ts`）とサーバー側で別々に持っていた値を、サーバー側に一本化する。
* GNews の 1 日 1,000 リクエストとの関係は現行設計書 8.6 と同じ（学生のみが上限まで使った場合、約 100 人/日で枠に達する）。

## **6.5 Workers の実行制限**

* Free プランは 1 リクエストあたりの CPU 時間が 10ms・サブリクエスト 50 回。外部 API の待ち時間は CPU 時間に含まれないが、JSON 処理や X コンプライアンス同期（1,000 件）の余裕を見て、本番は **Workers Paid（USD 5/月）** を推奨する。
* D1 への保存・更新は `DB.batch()` でまとめる。

---

# **7. フロントエンド改修設計**

## **7.1 パッケージ**

* 削除: `@supabase/supabase-js`
* 追加: `hono`, `zod`（`4.5.0` 以上推奨、本番）、`wrangler`, `@cloudflare/workers-types`, `@cloudflare/vite-plugin`（開発）

## **7.2 ファイル別の改修内容**

| ファイル | 改修内容 |
| :--- | :--- |
| `src/types/index.ts` | `@supabase/supabase-js` 依存をなくすため、認証ユーザー用の **`AuthUser` 型**（`id`, `email`, `display_name`, `avatar_url`, `role`）およびクォータ情報型を定義する |
| `src/lib/supabase.ts` → `src/lib/api.ts` | Cookie 認証（`credentials: 'include'`）付きの fetch ラッパーに置き換える。`VITE_SUPABASE_*` は不要 |
| `src/contexts/AuthContext.tsx` | `GET /api/auth/me` で `AuthUser`・ロール・取得件数の上限を取得。サインインは `/api/auth/google` へ遷移、サインアウトは `POST /api/auth/logout`。URL の `auth_error=domain` を読み取り、ドメイン外のエラーを表示（現行のドメイン判定・エラー表示を踏襲） |
| `src/components/Header.tsx` | Supabase Auth 固有の `user?.user_metadata?.avatar_url` および `user?.user_metadata?.full_name` 参照を、**`user?.avatar_url` および `user?.display_name`** に変更する |
| `src/services/searchService.ts` | `POST /api/searches/execute` を呼ぶ。保存はサーバー側で行うため、応答の `search` と `items` をそのまま使う |
| `src/App.tsx` | `supabase.from(...)` の呼び出しをすべて `api.ts` の関数に置き換える。`warnings` と残り件数をトースト表示（現行と同じ） |
| `src/components/SearchPanel.tsx` | 取得件数の選択肢と上限の案内を `/api/auth/me` の値から表示（`src/lib/searchLimits.ts` は削除） |
| `src/components/AdminConsole.tsx` / `UserDetailView.tsx` | `/api/admin/*` に置き換える（必要に応じて手動 X 同期ボタンを配置可能） |
| `src/components/PrivacyPolicy.tsx` | ① 第 4.2 項の委託先「Supabase Inc.」を「Cloudflare, Inc.（アプリケーション・データベースのホスティング）」に変更。<br>② 第 5 項の「Supabase上のデータベース / Row Level Security / **認証にはSupabase AuthおよびGoogle OAuthを使用しており**」を「Cloudflare D1 / アプリケーション層のアクセス制御 / 認証にはGoogle OAuth 2.0を使用しており」に変更（**Supabase Auth の記述を完全削除**）。<br>③ 第 7 項を「ローカルストレージ」から「認証セッション維持のための Cookie（HttpOnly）」に変更。共有範囲（本人と教員アカウントのみ）、`@nua.ac.jp` 限定、外部送信先（GNews・X）は現行どおり |
| `src/components/TermsOfService.tsx` | 内容は現行（取得件数の上限、X・ニュース記事の取り扱い）を維持 |
| `public/_headers` | 新規作成。静的アセット向けの `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`, `Content-Security-Policy` を設定 |
| `index.html` / `README.md` / `.bolt/` / `supabase/` | Bolt の OGP 画像・バッジ・設定を削除。`supabase/` は移行完了後にアーカイブ |

---

# **8. 既存データの引き継ぎ（JSON 手動エクスポート）**

## **8.1 前提**

* 旧システムで **マイグレーション `20261128100100_purge_gemini_grounding_results.sql`（旧 Gemini 由来データの削除）を適用した後**のデータを移行する。
* 移行は、旧システム（Supabase の Table Editor / SQL Editor）からテーブルごとに **JSON を手動でエクスポート**し、変換スクリプトで D1 投入用の SQL に変換して行う。

## **8.2 移行対象と順序**

| 順序 | テーブル | 移行 | 備考 |
| :---: | :--- | :---: | :--- |
| 1 | `profiles` | ✅ | `google_sub` は NULL で投入 |
| 2 | `searches` | ✅ | |
| 3 | `scraped_items` | ✅ | 旧 Gemini 由来の行は本文削除済みのまま移行（コード・メモを保持するため） |
| 4 | `qualitative_codes` | ✅ | |
| 5 | `item_codings` | ✅ | |
| 6 | `api_usage_logs` | ✅ | |
| 7 | `admin_labels` | ✅ | |
| 8 | `admin_comments` | ✅ | |
| — | `search_quota_events` | ❌ | 日単位でリセットされるため不要 |
| — | `auth.users` / セッション | ❌ | 移行後に全員が再ログインする |

## **8.3 エクスポート手順（旧システム）**

1. 旧システムへの書き込みを止める（メンテナンスを告知し、旧画面を停止する）。
2. 事前チェックを実行する（すべて 0 件であること）。

```sql
-- 削除漏れの旧 Gemini データがないこと
SELECT count(*) FROM public.scraped_items
WHERE raw_metadata->>'source' IN ('gemini_grounding', 'gemini_no_grounding')
  AND content_removed_at IS NULL;

-- メールアドレスの重複がないこと（アカウント引き継ぎを一意にするため）
SELECT lower(email), count(*) FROM public.profiles GROUP BY lower(email) HAVING count(*) > 1;

-- profiles に存在しない user_id / admin_user_id や存在しない item_id を参照する孤立データがないこと
SELECT 'searches', count(*) FROM public.searches s WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = s.user_id)
UNION ALL SELECT 'scraped_items', count(*) FROM public.scraped_items i WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = i.user_id)
UNION ALL SELECT 'qualitative_codes', count(*) FROM public.qualitative_codes c WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = c.user_id)
UNION ALL SELECT 'item_codings', count(*) FROM public.item_codings c WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = c.user_id)
UNION ALL SELECT 'api_usage_logs', count(*) FROM public.api_usage_logs l WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.user_id)
UNION ALL SELECT 'admin_labels(user)', count(*) FROM public.admin_labels al WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = al.admin_user_id)
UNION ALL SELECT 'admin_labels(item)', count(*) FROM public.admin_labels al WHERE NOT EXISTS (SELECT 1 FROM public.scraped_items si WHERE si.id = al.item_id)
UNION ALL SELECT 'admin_comments(user)', count(*) FROM public.admin_comments ac WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ac.admin_user_id)
UNION ALL SELECT 'admin_comments(item)', count(*) FROM public.admin_comments ac WHERE NOT EXISTS (SELECT 1 FROM public.scraped_items si WHERE si.id = ac.item_id);
```

3. `@nua.ac.jp` 以外のアカウントの扱いを決める（移行しても新システムではログインできない。除外する場合は 8.4 のカスケード除外機能を用いる）。
4. **JSON エクスポート方法（破損防止）**:
   * SQL Editor の単一セル `json_agg` で 1,000 行を一括表示すると、記事本文が大きい場合に**表示切り詰め・コピー欠損・ブラウザフリーズ**が起きやすい。
   * 原則として **Supabase Table Editor のエクスポート機能**、または SQL Editor を使う場合は **100〜200 行ずつの分割ダウンロード**（`ORDER BY id LIMIT 200 OFFSET ...`）で取得し、`export/<テーブル名>_001.json` として保存する。
5. 各テーブルの総件数を `SELECT count(*)` で記録しておく（移行後の照合用）。

## **8.4 変換スクリプト（`scripts/convert-supabase-json.ts`）**

| 対象 | 変換・検証仕様 |
| :--- | :--- |
| 入力検証 | 読み込んだ全 JSON ファイルの構文検証と配列結合を行い、8.3 で記録した各テーブルの件数と一致することをチェックする |
| `@nua.ac.jp` 外除外（オプション） | 除外指定時、`profiles` から `@nua.ac.jp` 以外を除いた有効 `user_id` セットを作成し、**子テーブルも親子連鎖で一貫除外する**（`searches` → `scraped_items` → `item_codings` / `admin_labels` / `admin_comments`、および `qualitative_codes` / `api_usage_logs`。`admin_labels` / `admin_comments` は `admin_user_id` が有効でない場合も除外） |
| `profiles` | `google_sub = NULL`、`updated_at = created_at` |
| `text[]` 列 | `JSON.stringify(配列 ?? [])` |
| `raw_metadata` | `JSON.stringify(オブジェクト ?? {})` |
| 日時 | `new Date(値).toISOString()`（`NULL` は `NULL`） |
| `scraped_items` | `content_removed_at` / `compliance_checked_at` を変換。安全策として、`raw_metadata.source` が `gemini_grounding` / `gemini_no_grounding` で未削除の行があれば、本文などを消去してから出力する |
| SQL 出力形式 | **D1 の 1 文あたり 100 KB 上限を超えないよう、マルチ行 `INSERT` は使わず「1 行 1 `INSERT` 文」で出力する**。文字列中のシングルクォートはエスケープする |
| ファイル分割 | 親子の順序で、**ファイルサイズ上限（例: 500 KB 未満、または最大 200 文ごと）**で分割出力する（例: `03_scraped_items_001.sql`）。親子順に投入するため `PRAGMA defer_foreign_keys = true;` は付けない |

## **8.5 D1 への投入と初期管理者確定**

```bash
# 1. ローカルでリハーサル
npx wrangler d1 migrations apply research-scraper-db --local
npx wrangler d1 execute research-scraper-db --local --file=./export/sql/01_profiles_001.sql
# ...（親子順にすべて実行）
npx wrangler d1 execute research-scraper-db --local --file=./scripts/ensure-initial-admin.sql

# 2. 本番
npx wrangler d1 migrations apply research-scraper-db --remote
npx wrangler d1 execute research-scraper-db --remote --file=./export/sql/01_profiles_001.sql
# ...（親子順にすべて実行）
npx wrangler d1 execute research-scraper-db --remote --file=./scripts/ensure-initial-admin.sql
```

> `ensure-initial-admin.sql` を移行データ投入後に実行することで、`d-mukai@nua.ac.jp` が移行済みデータに存在する場合は元の UUID を保持したまま `role = 'admin'` に確定し、存在しない場合も新規に管理者として登録される。

## **8.6 移行後の検証**

1. **件数の一致**: 8.3 で記録した件数（ドメイン外除外を行った場合は除外後件数）と D1 の各テーブルの件数が一致すること（`profiles` は `d-mukai@nua.ac.jp` を新規追加した場合のみ +1）。
2. **初期管理者の確認**: `SELECT id, email, role FROM profiles WHERE lower(email) = 'd-mukai@nua.ac.jp';` が 1 行かつ `role = 'admin'` であること。
3. **外部キー**: `PRAGMA foreign_key_check;` が 0 行であること。
4. **JSON の妥当性**: `json_valid()` に違反する行が 0 件であること。
5. **旧 Gemini データ**: `raw_metadata` の `source` が Gemini 由来で、`content_removed_at IS NULL` の行が 0 件であること。
6. **動作確認**:
   * `d-mukai@nua.ac.jp` でログイン → `google_sub` が紐付き、管理者コンソールから全学生のデータと API 利用状況を閲覧できる。
   * 移行済みの学生アカウントでログイン → 過去の検索・コード・メモ・教員のフィードバックが表示される。
   * `@nua.ac.jp` 以外の Google アカウント（および Workspace 外アカウント）ではログインできない。
   * 学生は 1 回 20 件・1 日 100 件、教員は 1 回 40 件・1 日 500 件で止まる。
   * X とニュースの検索、手動 X 同期（`POST /api/admin/compliance/sync`）、コーディング、CSV エクスポートが動く。

## **8.7 切り替えと切り戻し**

1. 旧システムの書き込みを停止 → 8.3〜8.6 を実施 → 新しい URL を公開する。
2. 1〜2 週間安定稼働したら、旧 Bolt.new プロジェクトと Supabase プロジェクトを停止・削除する。
3. 新システムで致命的な問題が起きた場合は、旧システムの書き込み停止を解除し、旧 URL に戻す（旧データは変更していないため、そのまま再開できる）。

---

# **9. インフラ設定・運用・コスト**

## **9.1 `wrangler.jsonc` と D1 作成**

D1 データベースは日本からのレイテンシを抑えるため、作成時に必ず **`--location=apac`** を指定する。

```bash
npx wrangler d1 create research-scraper-db --location=apac
```

※ 管理画面のように D1 へ複数クエリを連続発行する処理のレスポンス改善が必要になった場合は、実測の上で Workers Placement（Smart Placement またはリージョンヒント）の有効化を検討する。

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "research-scraper",
  "main": "worker/index.ts",
  "compatibility_date": "2026-11-30",
  "compatibility_flags": ["nodejs_compat"],
  "observability": {
    "enabled": true,
    "redact_query_string": true,
    "logs": { "enabled": true, "head_sampling_rate": 1 },
    "traces": { "enabled": true, "head_sampling_rate": 0.1 }
  },
  "assets": {
    "directory": "./dist",
    "not_found_handling": "single-page-application",
    "binding": "ASSETS",
    "run_worker_first": ["/api/*"]
  },
  "d1_databases": [
    { "binding": "DB", "database_name": "research-scraper-db", "database_id": "<作成時に発行される ID>" }
  ],
  "triggers": {
    "crons": ["0 18 * * *"]
  },
  "vars": {
    "APP_ORIGIN": "https://<本番ドメイン>",
    "ALLOWED_EMAIL_DOMAIN": "nua.ac.jp",
    "NEWS_PROVIDER": "gnews",
    "NEWS_LANGUAGE": "ja",
    "NEWS_COUNTRY": "jp",
    "NEWS_PAGE_SIZE": "10",
    "NEWS_MAX_PAGES": "3",
    "STUDENT_MAX_PER_SEARCH": "20",
    "STUDENT_DAILY_ITEM_LIMIT": "100",
    "TEACHER_MAX_PER_SEARCH": "40",
    "TEACHER_DAILY_ITEM_LIMIT": "500",
    "COMPLIANCE_RECHECK_HOURS": "24",
    "COMPLIANCE_MAX_PER_RUN": "1000"
  }
}
```

## **9.2 シークレット（手動登録）とローカル開発設定**

実在の教員メールアドレス（`ADMIN_EMAILS`）や認証情報は平文で `wrangler.jsonc` に書かず、すべて Secret として登録する。

| 名前 | 用途 | 登録方法 |
| :--- | :--- | :--- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth | `wrangler secret put`（またはダッシュボード） |
| `X_BEARER_TOKEN` | X API | 同上 |
| `NEWS_API_KEY` | GNews API（アカデミック利用の承認後のキー） | **管理者が手動で登録** |
| `ADMIN_EMAILS` | 初期管理者メールアドレス（初期値 `d-mukai@nua.ac.jp`、カンマ区切り） | `wrangler secret put` |

* **ローカル開発（`.dev.vars`）**: プロジェクト直下に `.dev.vars`（`.gitignore` に追加）を作成し、上記 Secrets に加えて **`APP_ORIGIN=http://localhost:5173`** を記述して本番ドメイン設定を上書きする。Worker は `env.APP_ORIGIN.startsWith('https://')` で Cookie の `Secure` 属性と `__Host-` プレフィックスを自動切替する。

## **9.3 Google Cloud Console**

* 承認済みのリダイレクト URI: `https://<本番ドメイン>/api/auth/google/callback`、`http://localhost:5173/api/auth/google/callback`
* 旧 Supabase のコールバック URI は、旧システムの廃止後に削除する。

## **9.4 コスト**

| 項目 | 月額 | 備考 |
| :--- | :--- | :--- |
| Cloudflare Workers Paid（Workers + D1 + Static Assets + Cron Triggers） | USD 5 | **推奨**（1,000 件/日の X 同期およびサブリクエスト上限余裕のため）。Free（USD 0）でも小規模動作は可 |
| GNews API（アカデミック利用） | 承認条件による（申請中） | 1 日 1,000 リクエスト |
| X API | 従量課金 | 検索とコンプライアンス同期の取得件数に比例（現行と同じ） |
| （参考）Supabase Pro | USD 25 | 移設により不要 |

## **9.5 バックアップ・障害復旧・データ削除運用**

* **D1 Time Travel**: 任意の時点に戻せる（Paid は最大 30 日、Free は最大 7 日）。
* **定期エクスポート**: 学期末や大きな変更の前に `npx wrangler d1 export research-scraper-db --remote --output=backup_YYYYMMDD.sql` を実行し、学外に保管する。
* **アカウント削除・卒業時削除（プライバシーポリシー第 8 項対応）**:
  * 利用者本人からの削除請求があった場合や、年度末・卒業等で利用終了したアカウントを削除する場合は、本人確認の上で以下を実行する。`ON DELETE CASCADE` により `sessions`, `searches`, `scraped_items`, `qualitative_codes`, `item_codings`, `api_usage_logs`, `search_quota_events` および該当アイテムの管理者フィードバックがすべて削除される（作業前に必要に応じ学生へ CSV/JSON エクスポートを案内する）。
  ```sql
  DELETE FROM profiles WHERE lower(email) = lower('<対象メールアドレス>');
  ```

---

# **10. 移設ロードマップ**

| フェーズ | 作業 | 完了条件 |
| :--- | :--- | :--- |
| 1. 準備 | Cloudflare アカウント、D1 作成（`--location=apac`）、`wrangler.jsonc`（`observability` 含む）、`wrangler types` による `worker-configuration.d.ts` 生成、`0001_initial_schema.sql`・`ensure-initial-admin.sql` 作成、Google OAuth のリダイレクト URI 追加 | ローカルとリモートの D1 に 10 テーブルが作成され、ローカル D1 に `d-mukai@nua.ac.jp` が `admin` として登録される |
| 2. バックエンド | 認証（PKCE・ID トークン・`hd`・`__Host-` Cookie）、ミドルウェア（CSRF 欠落拒否・`Cache-Control: no-store`・セキュリティヘッダ）、全 API、取得件数の `DB.batch` 予約＋`try ... finally` 精算、X / GNews（`X-Api-Key` ヘッダ）検索、Cron Trigger＋`POST /api/admin/compliance/sync` | ローカルで全 API が動き、上限・`hd` ドメイン制限・CSRF・認可・例外時精算のテストが通る |
| 3. フロントエンド | `AuthUser` 型追加、`Header.tsx`・`api.ts`・各画面の置き換え、`PrivacyPolicy.tsx` 更新、`public/_headers` 作成、Bolt / Supabase 関連の削除 | 型チェック・lint・ビルドが通る |
| 4. データ移行 | 旧システムで Gemini 削除マイグレーションを適用 → 事前チェック → 分割/Table Editor で JSON エクスポート → 変換 → ローカルでリハーサル → 本番投入 → `ensure-initial-admin.sql` 実行 → 検証 | 8.6 の検証がすべて合格し、`d-mukai@nua.ac.jp` が `role = 'admin'` で引き継がれる |
| 5. 公開 | Secrets 登録（`NEWS_API_KEY` / `ADMIN_EMAILS` 含む）、`wrangler deploy`、動作確認、旧システムの停止 | 新 URL で全機能が動き、旧システムを廃止できる |
