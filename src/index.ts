import { Hono } from "hono";
import type { Env } from "./types";
import { limitsFor } from "./limits";
import { runCollection } from "./store";
import { liveVm } from "./postgres";
import { authMode, checkPassword, createSession, isAuthorized, SESSION_COOKIE, SESSION_HOURS } from "./auth";

const app = new Hono<{ Bindings: Env }>();

const MAX_FAILURES = 10; // por IP, a cada 15 minutos

/** Login com senha (quando ADMIN_PASSWORD está configurada). */
app.post("/api/login", async (c) => {
  if (!c.env.ADMIN_PASSWORD) return c.json({ error: "Login com senha não está ligado" }, 400);
  const ip = c.req.header("CF-Connecting-IP") ?? "?";
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const fails = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND at >= ?")
    .bind(ip, since).first<{ n: number }>();
  if ((fails?.n ?? 0) >= MAX_FAILURES) {
    return c.json({ error: "Muitas tentativas. Espere 15 minutos." }, 429);
  }
  const body = await c.req.json<{ senha?: string }>().catch(() => ({} as { senha?: string }));
  if (!(await checkPassword(c.env, String(body.senha ?? "")))) {
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO login_failures (ip, at) VALUES (?, ?)").bind(ip, new Date().toISOString()),
      c.env.DB.prepare("DELETE FROM login_failures WHERE at < ?").bind(since),
    ]);
    return c.json({ error: "Senha incorreta" }, 401);
  }
  const value = await createSession(c.env);
  c.header("Set-Cookie", `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`);
  return c.json({ ok: true });
});

app.post("/api/logout", (c) => {
  c.header("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
  return c.json({ ok: true });
});

// O resto de /api exige login (senha ou Cloudflare Access; localhost em desenvolvimento).
app.use("/api/*", async (c, next) => {
  if (!(await isAuthorized(c.req.raw, c.env))) {
    return c.json({ error: "unauthorized", login: authMode(c.env) }, 401);
  }
  await next();
});

app.get("/api/me", (c) => c.json({ login: authMode(c.env), live: !!c.env.HD_VM }));

/** Modo "Ao vivo": leitura instantânea da VM, sem gravar. */
app.get("/api/live", async (c) => {
  try {
    const r = await liveVm(c.env);
    if (!r) return c.json({ error: "Postgres da VM não configurado" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json(r);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + "01";

/** Cards de uso x limite do plano + totais de tráfego. */
app.get("/api/overview", async (c) => {
  const db = c.env.DB;
  const limits = limitsFor(c.env.CF_PLAN);

  const usage = await Promise.all(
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

  // Bancos Postgres (VM e Supabase): último valor medido do servidor
  const pgLatest = await db.prepare(
    `SELECT m.service, m.metric, m.value AS v, m.date AS d FROM daily_metrics m
     JOIN (SELECT service, metric, MAX(date) AS d FROM daily_metrics
           WHERE service IN ('pg_vm', 'pg_supa') AND resource = '_servidor' GROUP BY service, metric) x
       ON m.service = x.service AND m.metric = x.metric AND m.date = x.d
     WHERE m.resource = '_servidor'`,
  ).all<{ service: string; metric: string; v: number; d: string }>();
  const pg = (service: string, metric: string) => pgLatest.results.find((r) => r.service === service && r.metric === metric);
  const MB = 1e6;
  const supaPaid = (c.env.SUPABASE_PLANO ?? "free") === "pro";
  const dbCards: any[] = [];
  const card = (service: string, metric: string, label: string, unit: "count" | "bytes" | "load", limit: number | null) => {
    const r = pg(service, metric);
    if (!r) return;
    dbCards.push({ service, metric, label, unit, period: /(Avg|Max)$/.test(metric) ? "day" : "current", limit, used: r.v, asOf: r.d, pct: limit ? r.v / limit : 0 });
  };
  const vmMax = pg("pg_vm", "maxConnections")?.v ?? null;
  const vmMem = pg("pg_vm", "memTotal")?.v ?? null;
  const vmCpus = pg("pg_vm", "cpus")?.v ?? null;
  card("pg_vm", "memUsedAvg", "VM · RAM média", "bytes", vmMem);
  card("pg_vm", "memUsedMax", "VM · RAM pico", "bytes", vmMem);
  card("pg_vm", "loadAvg", "VM · CPU carga média", "load", vmCpus);
  card("pg_vm", "storageBytes", "Postgres VM · tamanho total", "bytes", null);
  card("pg_vm", "connections", "Postgres VM · conexões", "count", vmMax);
  card("pg_supa", "storageBytes", "Supabase · banco", "bytes", supaPaid ? 8000 * MB : 500 * MB);
  card("pg_supa", "fileBytes", "Supabase · arquivos (Storage)", "bytes", supaPaid ? 100_000 * MB : 1000 * MB);
  card("pg_supa", "connections", "Supabase · conexões", "count", pg("pg_supa", "maxConnections")?.v ?? null);

  const traffic = await db.prepare(
    `SELECT metric, SUM(value) AS v FROM daily_metrics
     WHERE service = 'zones' AND date >= ? GROUP BY metric`,
  ).bind(monthStart()).all<{ metric: string; v: number }>();

  const lastRun = await db.prepare(
    "SELECT * FROM collect_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1",
  ).first<any>();

  return c.json({
    plan: c.env.CF_PLAN,
    monthStart: monthStart(),
    usage,
    databases: dbCards,
    vm: pg("pg_vm", "pgUptimeSec")
      ? {
          uptimeSec: pg("pg_vm", "uptimeSec")?.v ?? null,
          pgUptimeSec: pg("pg_vm", "pgUptimeSec")?.v ?? null,
          memTotal: vmMem,
          memUsed: pg("pg_vm", "memUsed")?.v ?? null,
          cpus: vmCpus,
          load1: pg("pg_vm", "load1")?.v ?? null,
          asOf: pg("pg_vm", "pgUptimeSec")?.d ?? null,
        }
      : null,
    supabasePlan: supaPaid ? "pro" : "free",
    traffic: Object.fromEntries(traffic.results.map((r) => [r.metric, r.v])),
    lastRun: lastRun ? { ...lastRun, errors: JSON.parse(lastRun.errors ?? "[]") } : null,
  });
});

/** Série diária de uma métrica (soma de todos os recursos). */
app.get("/api/history", async (c) => {
  const service = c.req.query("service") ?? "workers";
  const metric = c.req.query("metric") ?? "requests";
  const days = Math.min(Number(c.req.query("days") ?? 30), 366);
  const from = new Date(Date.now() - (days - 1) * 86400_000).toISOString().slice(0, 10);
  const resource = c.req.query("resource");
  const rows = resource
    ? await c.env.DB.prepare(
        `SELECT date, SUM(value) AS value FROM daily_metrics
         WHERE service = ? AND metric = ? AND date >= ? AND resource = ? GROUP BY date ORDER BY date`,
      ).bind(service, metric, from, resource).all()
    : await c.env.DB.prepare(
        `SELECT date, SUM(value) AS value FROM daily_metrics
         WHERE service = ? AND metric = ? AND date >= ? AND resource <> '_servidor' GROUP BY date ORDER BY date`,
      ).bind(service, metric, from).all();
  return c.json({ service, metric, from, points: rows.results });
});

/** Inventário de recursos com o uso do mês por métrica. */
app.get("/api/resources", async (c) => {
  const db = c.env.DB;
  const inv = await db.prepare("SELECT * FROM inventory ORDER BY service, name").all<any>();
  const month = await db.prepare(
    `SELECT service, resource, metric, SUM(value) AS v FROM daily_metrics
     WHERE date >= ? AND metric NOT IN ('storageBytes', 'objects', 'keys', 'connections', 'maxConnections', 'fileBytes', 'memTotal', 'memUsed', 'load1', 'cpus', 'uptimeSec', 'pgUptimeSec', 'memUsedAvg', 'memUsedMax', 'loadAvg', 'loadMax', 'connectionsAvg', 'connectionsMax')
     GROUP BY service, resource, metric`,
  ).bind(monthStart()).all<any>();
  const latest = await db.prepare(
    `SELECT m.service, m.resource, m.metric, m.value AS v FROM daily_metrics m
     JOIN (SELECT service, resource, metric, MAX(date) AS d FROM daily_metrics
           WHERE metric IN ('storageBytes', 'objects', 'keys', 'connections', 'maxConnections', 'fileBytes', 'memTotal', 'memUsed', 'load1', 'cpus', 'uptimeSec', 'pgUptimeSec', 'memUsedAvg', 'memUsedMax', 'loadAvg', 'loadMax', 'connectionsAvg', 'connectionsMax') GROUP BY service, resource, metric) x
       ON m.service = x.service AND m.resource = x.resource AND m.metric = x.metric AND m.date = x.d`,
  ).all<any>();

  const stats = new Map<string, Record<string, number>>();
  for (const r of [...month.results, ...latest.results]) {
    const k = `${r.service}|${r.resource}`;
    const s = stats.get(k) ?? {};
    s[r.metric] = r.v;
    stats.set(k, s);
  }

  const known = new Set<string>();
  const out = inv.results.map((i) => {
    known.add(`${i.service}|${i.resource_id}`);
    return {
      service: i.service, id: i.resource_id, name: i.name,
      info: JSON.parse(i.info ?? "null"),
      stats: stats.get(`${i.service}|${i.resource_id}`) ?? {},
    };
  });
  // Recursos com métricas mas sem inventário (ex.: token sem permissão de listagem)
  for (const [k, s] of stats) {
    if (known.has(k)) continue;
    const [service, id] = k.split("|");
    out.push({ service, id, name: id, info: null, stats: s });
  }
  return c.json({ resources: out });
});

/** Coleta manual. ?days=31 faz backfill do último mês. */
app.post("/api/collect", async (c) => {
  if (!c.env.CF_API_TOKEN) return c.json({ error: "CF_API_TOKEN não configurado" }, 500);
  const days = Math.min(Math.max(Number(c.req.query("days") ?? 2), 1), 31);
  return c.json(await runCollection(c.env, days));
});

app.get("/api/runs", async (c) => {
  const rows = await c.env.DB.prepare("SELECT * FROM collect_runs ORDER BY id DESC LIMIT 20").all<any>();
  return c.json({ runs: rows.results.map((r) => ({ ...r, errors: JSON.parse(r.errors ?? "[]") })) });
});

export default {
  fetch: app.fetch,
  // Cron: atualiza hoje e ontem (dados de ontem ainda podem chegar atrasados).
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runCollection(env, 2));
  },
} satisfies ExportedHandler<Env>;
