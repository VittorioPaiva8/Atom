export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CF_API_TOKEN: string;
  CF_ACCOUNT_ID: string;
  CF_PLAN: string;
  CF_CICLO_DIA?: string; // dia em que começa o ciclo de cobrança da Cloudflare (ex.: 24) // "free" | "paid"
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  ADMIN_PASSWORD: string; // senha do painel (segredo)
  HD_VM?: Hyperdrive; // Postgres do servidor interno (VM), via Hyperdrive
  SUPABASE_DB_URL?: string; // conexão direta com o Postgres do Supabase (segredo)
  SUPABASE_NOME?: string; // nome exibido para o projeto do Supabase
  SUPABASE_PLANO?: string; // "free" | "pro"
  ATOM_MAPA?: string; // sistema=banco quando o nome não bate (ex.: "permuta=permutas")
  ATOM_SITES?: string; // URLs extras para monitorar, separadas por vírgula
  ALERTA_GCHAT_WEBHOOK?: string; // webhook do espaço do Google Chat (segredo)
  ALERTA_EMAIL_URL?: string; // URL do Apps Script que envia o e-mail (segredo)
  ALERTA_EMAIL_CHAVE?: string; // chave combinada com o Apps Script (segredo)
  ALERTA_RAM?: string; // % (padrão 90)
  ALERTA_DISCO?: string; // % (padrão 85)
  ALERTA_CPU?: string; // % da carga sobre os núcleos (padrão 90)
  ALERTA_CONEXOES?: string; // % do max_connections (padrão 85)
}
