/**
 * Limites dos planos da Cloudflare usados para calcular % de uso.
 * period:
 *   "day"     → compara com o valor de hoje (UTC)
 *   "month"   → compara com a soma do mês corrente
 *   "current" → compara com o último valor medido (armazenamento)
 * Confira os valores atuais em developers.cloudflare.com/<produto>/platform/pricing
 * e ajuste aqui se o seu plano mudar.
 */
export type Limit = {
  service: string;
  metric: string;
  label: string;
  unit: "count" | "bytes";
  period: "day" | "month" | "current";
  limit: number;
};

const GB = 1e9;

const FREE: Limit[] = [
  { service: "workers", metric: "requests",     label: "Workers · requisições",   unit: "count", period: "day",     limit: 100_000 },
  { service: "d1",      metric: "rowsRead",     label: "D1 · linhas lidas",       unit: "count", period: "day",     limit: 5_000_000 },
  { service: "d1",      metric: "rowsWritten",  label: "D1 · linhas escritas",    unit: "count", period: "day",     limit: 100_000 },
  { service: "d1",      metric: "storageBytes", label: "D1 · armazenamento",      unit: "bytes", period: "current", limit: 5 * GB },
  { service: "r2",      metric: "storageBytes", label: "R2 · armazenamento",      unit: "bytes", period: "current", limit: 10 * GB },
  { service: "r2",      metric: "classA",       label: "R2 · operações Classe A", unit: "count", period: "month",   limit: 1_000_000 },
  { service: "r2",      metric: "classB",       label: "R2 · operações Classe B", unit: "count", period: "month",   limit: 10_000_000 },
  { service: "kv",      metric: "reads",        label: "KV · leituras",           unit: "count", period: "day",     limit: 100_000 },
  { service: "kv",      metric: "writes",       label: "KV · escritas",           unit: "count", period: "day",     limit: 1_000 },
  { service: "kv",      metric: "storageBytes", label: "KV · armazenamento",      unit: "bytes", period: "current", limit: 1 * GB },
];

// Workers Paid: valores INCLUSOS no plano (acima disso é cobrado à parte).
const PAID: Limit[] = [
  { service: "workers", metric: "requests",     label: "Workers · requisições",   unit: "count", period: "month",   limit: 10_000_000 },
  { service: "d1",      metric: "rowsRead",     label: "D1 · linhas lidas",       unit: "count", period: "month",   limit: 25_000_000_000 },
  { service: "d1",      metric: "rowsWritten",  label: "D1 · linhas escritas",    unit: "count", period: "month",   limit: 50_000_000 },
  { service: "d1",      metric: "storageBytes", label: "D1 · armazenamento",      unit: "bytes", period: "current", limit: 5 * GB },
  { service: "r2",      metric: "storageBytes", label: "R2 · armazenamento",      unit: "bytes", period: "current", limit: 10 * GB },
  { service: "r2",      metric: "classA",       label: "R2 · operações Classe A", unit: "count", period: "month",   limit: 1_000_000 },
  { service: "r2",      metric: "classB",       label: "R2 · operações Classe B", unit: "count", period: "month",   limit: 10_000_000 },
  { service: "kv",      metric: "reads",        label: "KV · leituras",           unit: "count", period: "month",   limit: 10_000_000 },
  { service: "kv",      metric: "writes",       label: "KV · escritas",           unit: "count", period: "month",   limit: 1_000_000 },
  { service: "kv",      metric: "storageBytes", label: "KV · armazenamento",      unit: "bytes", period: "current", limit: 1 * GB },
];

export function limitsFor(plan: string): Limit[] {
  return plan === "paid" ? PAID : FREE;
}
