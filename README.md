# Research Scraper & Coding Studio

学生の研究・探究活動を支援する「X・ニュースデータ収集および質的データコーディング Web アプリケーション」です。
Cloudflare Workers（Static Assets + Hono API）および Cloudflare D1（SQLite）上で動作します。

## 構成概要

- **フロントエンド**: React 18 + Vite 5 + Tailwind CSS（`src/`）
- **バックエンド API**: Cloudflare Workers + Hono + Zod（`worker/`）
- **データベース**: Cloudflare D1（`migrations/0001_initial_schema.sql`）
- **認証**: Google Workspace for Education（`@nua.ac.jp` 限定、OAuth 2.0 + PKCE + `__Host-session` Cookie）
- **収集ソース**: X API v2 / GNews API（`X-Api-Key` ヘッダ認証）

## ローカル開発セットアップ

1. 依存関係のインストール:
   ```bash
   npm install
   ```
2. 環境変数ファイルの作成:
   `.dev.vars.example` を `.dev.vars` にコピーし、Google OAuth・X API・GNews API キーを設定します。
3. ローカル D1 の初期化と初期管理者（`d-mukai@nua.ac.jp`）の登録:
   ```bash
   npm run db:migrate:local
   npm run db:seed:admin:local
   ```
4. 開発サーバー起動（2つのターミナルで実行）:
   ```bash
   npm run dev:worker
   npm run dev
   ```

## デプロイ手順（本番）

1. D1 データベースの作成（`--location=apac`）と `wrangler.jsonc` の `database_id` 更新:
   ```bash
   npx wrangler d1 create research-scraper-db --location=apac
   ```
2. `wrangler.jsonc` の `APP_ORIGIN` を本番 URL に更新。
3. シークレット登録:
   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put X_BEARER_TOKEN
   npx wrangler secret put NEWS_API_KEY
   npx wrangler secret put ADMIN_EMAILS
   ```
4. リモート D1 マイグレーションおよび初期管理者登録（既存データ移行時は `docs/Cloudflare移設_システム設計書.md` 第 8 章の手順を実施）:
   ```bash
   npx wrangler d1 migrations apply research-scraper-db --remote
   npx wrangler d1 execute research-scraper-db --remote --file=./scripts/ensure-initial-admin.sql
   ```
5. ビルド＆デプロイ:
   ```bash
   npm run deploy
   ```

詳細は [Cloudflare移設_システム設計書.md](docs/Cloudflare移設_システム設計書.md) を参照してください。
