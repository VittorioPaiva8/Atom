import type { Env } from "./types";
import { limitsFor } from "./limits";

const today = () => new Date().toISOString().slice(0, 10);
/**
 * Início do ciclo de cobrança da Cloudflare (CF_CICLO_DIA, ex.: 24 → de 24/12 a 23/01).
 * Sem a variável, usa o mês calendário (dia 1).
 */
export function cycleStart(env: Env): string {
  const dia = Math.min(Math.max(Number(env.CF_CICLO_DIA) || 1, 1), 28);
  const now = new Date();
  let y = now.getUTCFullYear(), m = now.getUTCMonth();
  if (now.getUTCDate() < dia) { m -= 1; if (m < 0) { m = 11; y -= 1; } }
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

/** Uso x limite do plano da Cloudflare (cards do painel e alertas). */
export async function computeUsage(env: Env) {
  const db = env.DB;
  const limits = limitsFor(env.CF_PLAN);
  return Promise.all(
    limits.map(async (l) => {
      let row: { v: number | null; d: string | null } | null;
      if (l.period === "current") {
        row = await db.prepare(
          `SELECT SUM(value) AS v, date AS d FROM daily_metrics
           WHERE service = ?1 AND metric = ?2
             AND date = (SELECT MAX(date) FROM daily_metrics WHERE service = ?1 AND metric = ?2)`,
        ).bind(l.service, l.metric).first();
      } else {
        const from = l.period === "day" ? today() : cycleStart(env);
        row = await db.prepare(
          `SELECT SUM(value) AS v, MAX(date) AS d FROM daily_metrics
           WHERE service = ? AND metric = ? AND date >= ?`,
        ).bind(l.service, l.metric, from).first();
      }
      const used = row?.v ?? 0;
      return { ...l, used, asOf: row?.d ?? null, pct: l.limit ? used / l.limit : 0 };
    }),
  );
}
