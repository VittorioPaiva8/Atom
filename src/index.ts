import { Hono } from "hono";
import type { Env } from "./types";
import { limitsFor } from "./limits";
import { runCollection } from "./store";
import { liveVm } from "./postgres";
import { computeUsage, cycleStart } from "./usage";
import { checkSites } from "./sites";
import { raioxReport } from "./raiox";
import { sistemaReport } from "./sistema";
import { activeAlerts, alertChannels, evaluateAlerts, sendChat } from "./alerts";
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

/** Cards de uso x limite do plano + totais de tráfego. */
app.get("/api/overview", async (c) => {
  const db = c.env.DB;
  const limits = limitsFor(c.env.CF_PLAN);

  const usage = await computeUsage(c.env);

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
  card("pg_vm", "diskUsed", "VM · disco", "bytes", pg("pg_vm", "diskTotal")?.v ?? null);
  card("pg_vm", "storageBytes", "Postgres VM · tamanho total", "bytes", null);
  card("pg_vm", "connections", "Postgres VM · conexões", "count", vmMax);
  card("pg_supa", "storageBytes", "Supabase · banco", "bytes", supaPaid ? 8000 * MB : 500 * MB);
  card("pg_supa", "fileBytes", "Supabase · arquivos (Storage)", "bytes", supaPaid ? 100_000 * MB : 1000 * MB);
  card("pg_supa", "connections", "Supabase · conexões", "count", pg("pg_supa", "maxConnections")?.v ?? null);

  const traffic = await db.prepare(
    `SELECT metric, SUM(value) AS v FROM daily_metrics
     WHERE service = 'zones' AND date >= ? GROUP BY metric`,
  ).bind(cycleStart(c.env)).all<{ metric: string; v: number }>();

  const lastRun = await db.prepare(
    "SELECT * FROM collect_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1",
  ).first<any>();

  return c.json({
    plan: c.env.CF_PLAN,
    monthStart: cycleStart(c.env),
    cicloDia: Number(c.env.CF_CICLO_DIA) || 1,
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
    disco: await diskForecast(c.env),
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
     WHERE date >= ? AND metric NOT IN ('storageBytes', 'objects', 'keys', 'connections', 'maxConnections', 'fileBytes', 'memTotal', 'memUsed', 'load1', 'cpus', 'uptimeSec', 'pgUptimeSec', 'memUsedAvg', 'memUsedMax', 'loadAvg', 'loadMax', 'connectionsAvg', 'connectionsMax', 'diskTotal', 'diskUsed')
     GROUP BY service, resource, metric`,
  ).bind(cycleStart(c.env)).all<any>();
  const latest = await db.prepare(
    `SELECT m.service, m.resource, m.metric, m.value AS v FROM daily_metrics m
     JOIN (SELECT service, resource, metric, MAX(date) AS d FROM daily_metrics
           WHERE metric IN ('storageBytes', 'objects', 'keys', 'connections', 'maxConnections', 'fileBytes', 'memTotal', 'memUsed', 'load1', 'cpus', 'uptimeSec', 'pgUptimeSec', 'memUsedAvg', 'memUsedMax', 'loadAvg', 'loadMax', 'connectionsAvg', 'connectionsMax', 'diskTotal', 'diskUsed') GROUP BY service, resource, metric) x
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

/** Previsão de quando o disco da VM enche, pela tendência dos últimos 30 dias. */
async function diskForecast(env: Env) {
  const rows = (await env.DB.prepare(
    `SELECT date, metric, value FROM daily_metrics WHERE service = 'pg_vm' AND resource = '_servidor'
       AND metric IN ('diskUsed', 'diskTotal') AND date >= ? ORDER BY date`,
  ).bind(new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10)).all<{ date: string; metric: string; value: number }>()).results;
  const used = rows.filter((r) => r.metric === "diskUsed");
  const total = rows.filter((r) => r.metric === "diskTotal").at(-1)?.value;
  if (!used.length || !total) return null;
  const last = used[used.length - 1].value;
  let perDay: number | null = null;
  if (used.length >= 3) {
    const xs = used.map((r) => Date.parse(r.date) / 86400_000), ys = used.map((r) => r.value);
    const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
    const num = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0), den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    perDay = den ? num / den : null;
  }
  const diasParaEncher = perDay && perDay > 0 ? (total - last) / perDay : null;
  return { usado: last, total, livre: total - last, crescimentoDia: perDay, diasParaEncher, diasDeDados: used.length };
}

/** A cada 5 min: testa os sistemas, lê a VM e avalia os alertas. */
async function monitor(env: Env) {
  const sites = await checkSites(env).catch(() => []);
  let live = null, liveError: string | null = null;
  if (env.HD_VM) {
    try { live = await liveVm(env); } catch (e) { liveError = e instanceof Error ? e.message : String(e); }
  }
  await evaluateAlerts(env, live, liveError, sites);
  return { sites: sites.length, live: !!live, liveError };
}

/** Status dos sistemas: último teste, disponibilidade 24 h e 7 dias, última queda. */
app.get("/api/sites", async (c) => {
  const db = c.env.DB;
  const d1 = new Date(Date.now() - 86400_000).toISOString(), d7 = new Date(Date.now() - 7 * 86400_000).toISOString();
  const rows = await db.prepare(
    `SELECT s.url, s.name, s.origem,
            (SELECT ok FROM site_checks WHERE url = s.url ORDER BY at DESC LIMIT 1) AS ok,
            (SELECT status FROM site_checks WHERE url = s.url ORDER BY at DESC LIMIT 1) AS status,
            (SELECT ms FROM site_checks WHERE url = s.url ORDER BY at DESC LIMIT 1) AS ms,
            (SELECT erro FROM site_checks WHERE url = s.url ORDER BY at DESC LIMIT 1) AS erro,
            (SELECT at FROM site_checks WHERE url = s.url ORDER BY at DESC LIMIT 1) AS ultimo,
            (SELECT AVG(ok) FROM site_checks WHERE url = s.url AND at >= ?1) AS up24,
            (SELECT AVG(ok) FROM site_checks WHERE url = s.url AND at >= ?2) AS up7,
            (SELECT AVG(ms) FROM site_checks WHERE url = s.url AND at >= ?1 AND ok = 1) AS ms24,
            (SELECT MAX(at) FROM site_checks WHERE url = s.url AND ok = 0) AS ultimaQueda
       FROM monitored_sites s ORDER BY s.name`,
  ).bind(d1, d7).all();
  return c.json({ sites: rows.results });
});

app.get("/api/sistema", async (c) => {
  const nome = c.req.query("nome");
  if (!nome) return c.json({ error: "informe ?nome=" }, 400);
  const dias = Math.min(Math.max(Number(c.req.query("dias") ?? 30), 7), 90);
  return c.json(await sistemaReport(c.env, nome, dias));
});

app.get("/api/raiox", async (c) => c.json(await raioxReport(c.env)));

app.get("/api/alertas", async (c) =>
  c.json({ ativos: await activeAlerts(c.env), canal: alertChannels(c.env).join(" e ") || null }));

app.post("/api/alertas/teste", async (c) => {
  if (!alertChannels(c.env).length) return c.json({ error: "Nenhum canal de alerta configurado (secrets ALERTA_EMAIL_URL e ALERTA_EMAIL_CHAVE)" }, 400);
  const ok = await sendChat(c.env, "🧪 *Atom:* teste de alerta. Se você está lendo isto, os avisos vão chegar aqui.");
  return ok ? c.json({ ok }) : c.json({ error: "O envio falhou. Confira a URL do Apps Script e a chave (as duas têm que ser iguais às do script)." }, 502);
});

/** Roda o monitor na hora (testes dos sistemas + alertas). */
app.post("/api/monitor", async (c) => c.json(await monitor(c.env)));

export default {
  fetch: app.fetch,
  // Cron: atualiza hoje e ontem (dados de ontem ainda podem chegar atrasados).
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (controller.cron === "*/5 * * * *") ctx.waitUntil(monitor(env));
    else ctx.waitUntil(runCollection(env, 2));
  },
} satisfies ExportedHandler<Env>;
