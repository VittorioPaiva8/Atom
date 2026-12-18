export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CF_API_TOKEN: string;
  CF_ACCOUNT_ID: string;
  CF_PLAN: string; // "free" | "paid"
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  ADMIN_PASSWORD: string; // senha do painel (segredo)
}
