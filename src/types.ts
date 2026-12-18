export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CF_API_TOKEN: string;
  CF_ACCOUNT_ID: string;
  CF_PLAN: string; // "free" | "paid"
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  ADMIN_PASSWORD: string; // senha do painel (segredo)
  HD_VM?: Hyperdrive; // Postgres do servidor interno (VM), via Hyperdrive
  SUPABASE_DB_URL?: string; // conexão direta com o Postgres do Supabase (segredo)
  SUPABASE_NOME?: string; // nome exibido para o projeto do Supabase
  SUPABASE_PLANO?: string; // "free" | "pro"
}
