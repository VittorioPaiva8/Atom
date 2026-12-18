import type { Env } from "./types";
import { collect } from "./cloudflare";
import { collectPostgres } from "./postgres";
import { discoverSites, saveSites } from "./sites";
import { collectRaiox } from "./raiox";

/** Executa a coleta e grava no D1. */
export async function runCollection(env: Env, days: number) {
  const startedAt = new Date().toISOString();
  const run = await env.DB.prepare("INSERT INTO collect_runs (started_at) VALUES (?) RETURNING id")
    .bind(startedAt).first<{ id: number }>();

  const [cf, pg, raiox, sites] = await Promise.all([
    collect(env, days),
    collectPostgres(env),
    collectRaiox(env),
    discoverSites(env).then((s) => saveSites(env, s)).then(() => [] as { step: string; message: string }[])
      .catch((e) => [{ step: "sistemas", message: e instanceof Error ? e.message : String(e) }]),
  ]);
  const metrics = [...cf.metrics, ...pg.metrics];
  const inventory = [...cf.inventory, ...pg.inventory];
  const errors = [...cf.errors, ...pg.errors, ...raiox, ...sites];
  const now = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [];
  const upMetric = env.DB.prepare(
    `INSERT INTO daily_metrics (date, service, resource, metric, value, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (date, service, resource, metric) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  for (const m of metrics) stmts.push(upMetric.bind(m.date, m.service, m.resource, m.metric, m.value ?? 0, now));

  const upInv = env.DB.prepare(
    `INSERT INTO inventory (service, resource_id, name, info, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (service, resource_id) DO UPDATE SET name = excluded.name, info = excluded.info, updated_at = excluded.updated_at`,
  );
  for (const i of inventory) stmts.push(upInv.bind(i.service, i.resource_id, i.name, JSON.stringify(i.info ?? null), now));

  // D1 aceita lotes; divide em blocos de 100 instruções.
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));

  // Amostras do servidor (RAM/CPU/conexões) → média e pico do dia
  if (pg.samples.length) {
    const date = now.slice(0, 10);
    const ins = env.DB.prepare(
      "INSERT INTO server_samples (at, service, mem_used, mem_total, load1, connections) VALUES (?, ?, ?, ?, ?, ?)",
    );
    await env.DB.batch([
      ...pg.samples.map((x) => ins.bind(now, x.service, x.mem_used, x.mem_total, x.load1, x.connections)),
      env.DB.prepare("DELETE FROM server_samples WHERE at < ?").bind(new Date(Date.now() - 120 * 86400_000).toISOString()),
    ]);
    for (const x of pg.samples) {
      const agg = await env.DB.prepare(
        `SELECT AVG(mem_used) AS mu, MAX(mem_used) AS mm, AVG(load1) AS la, MAX(load1) AS lm,
                AVG(connections) AS ca, MAX(connections) AS cm
           FROM server_samples WHERE service = ? AND substr(at, 1, 10) = ?`,
      ).bind(x.service, date).first<Record<string, number | null>>();
      const daily: [string, number | null | undefined][] = [
        ["memUsedAvg", agg?.mu], ["memUsedMax", agg?.mm], ["loadAvg", agg?.la], ["loadMax", agg?.lm],
        ["connectionsAvg", agg?.ca], ["connectionsMax", agg?.cm],
      ];
      await env.DB.batch(
        daily.filter(([, v]) => v != null).map(([metric, v]) => upMetric.bind(date, x.service, "_servidor", metric, v, now)),
      );
    }
  }

  await env.DB.prepare("UPDATE collect_runs SET finished_at = ?, ok = ?, rows = ?, errors = ? WHERE id = ?")
    .bind(new Date().toISOString(), errors.length ? 0 : 1, metrics.length, JSON.stringify(errors), run!.id)
    .run();

  return { rows: metrics.length, resources: inventory.length, errors };
}
