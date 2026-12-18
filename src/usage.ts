import type { Env } from "./types";
import { limitsFor } from "./limits";

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + "01";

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
        const from = l.period === "day" ? today() : monthStart();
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
