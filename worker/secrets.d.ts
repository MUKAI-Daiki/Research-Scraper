// Secrets configured via `wrangler secret put` or `.dev.vars` (bindings & vars are generated in worker-configuration.d.ts)
interface Env {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  X_BEARER_TOKEN: string;
  NEWS_API_KEY: string;
  ADMIN_EMAILS: string;
  GEMINI_API_KEY?: string;
}
