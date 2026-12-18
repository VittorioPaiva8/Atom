import type { Env } from "./types";
import type { CheckResult } from "./sites";
import { computeUsage } from "./usage";

type Live = Awaited<ReturnType<typeof import("./postgres").liveVm>>;

const HOURS_RESEND = 12; // lembra de novo a cada 12 h enquanto o problema continua
const num = (v: string | undefined, d: number) => (v && !isNaN(Number(v)) ? Number(v) : d);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const gb = (b: number) => `${(b / 1e9).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GB`;

export function alertChannels(env: Env): string[] {
  const c: string[] = [];
  if (env.ALERTA_EMAIL_URL && env.ALERTA_EMAIL_CHAVE) c.push("e-mail");
  if (env.ALERTA_GCHAT_WEBHOOK) c.push("Google Chat");
  return c;
}

/** E-mail pelo Apps Script da Controladoria (Gmail). O destinatário fica fixo no script. */
async function sendEmail(env: Env, text: string): Promise<boolean> {
  if (!env.ALERTA_EMAIL_URL || !env.ALERTA_EMAIL_CHAVE) return false;
  const plain = text.replace(/\*/g, "");
  const m = plain.match(/^(\S+)\s+Atom([^:]*):\s*([\s\S]*)$/);
  const assunto = (m ? `[Atom${m[2]}] ${m[1]} ${m[3]}` : `[Atom] ${plain}`).slice(0, 150);
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px">
    <p style="font-size:16px">${plain.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>
    <p style="color:#666">Horário: ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}<br>
    Painel: <a href="https://atom.controladoria2.workers.dev">atom.controladoria2.workers.dev</a></p></div>`;
  const res = await fetch(env.ALERTA_EMAIL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chave: env.ALERTA_EMAIL_CHAVE, assunto, texto: plain, html }),
    redirect: "follow",
  });
  const body = await res.text().catch(() => "");
  return res.ok && body.trim() === "ok";
}

async function sendGChat(env: Env, text: string): Promise<boolean> {
  if (!env.ALERTA_GCHAT_WEBHOOK) return false;
  const res = await fetch(env.ALERTA_GCHAT_WEBHOOK, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ text }),
  });
  return res.ok;
}

/** Envia por todos os canais configurados; true se pelo menos um entregou. */
export async function sendChat(env: Env, text: string): Promise<boolean> {
  const r = await Promise.all([sendEmail(env, text).catch(() => false), sendGChat(env, text).catch(() => false)]);
  return r.some(Boolean);
}

type State = { key: string; firing: number; count: number; since: string | null; last_sent: string | null; message: string | null; meta: string | null };

async function getState(env: Env, key: string): Promise<State> {
  return (
    (await env.DB.prepare("SELECT * FROM alert_state WHERE key = ?").bind(key).first<State>()) ??
    { key, firing: 0, count: 0, since: null, last_sent: null, message: null, meta: null }
  );
}
async function putState(env: Env, s: State) {
  await env.DB.prepare(
    `INSERT INTO alert_state (key, firing, count, since, last_sent, message, meta) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET firing = excluded.firing, count = excluded.count, since = excluded.since,
       last_sent = excluded.last_sent, message = excluded.message, meta = excluded.meta`,
  ).bind(s.key, s.firing, s.count, s.since, s.last_sent, s.message, s.meta).run();
}

/** Problema que dura: avisa quando começa (após `need` verificações seguidas), lembra a cada 12 h e avisa quando resolve. */
async function rule(env: Env, key: string, bad: boolean, message: string, need = 1) {
  const s = await getState(env, key);
  const now = new Date().toISOString();
  if (bad) {
    s.count += 1;
    s.message = message;
    if (!s.firing && s.count >= need) {
      s.firing = 1;
      s.since = now;
      if (await sendChat(env, `🔴 *Atom:* ${message}`)) s.last_sent = now;
    } else if (s.firing && (!s.last_sent || Date.now() - Date.parse(s.last_sent) > HOURS_RESEND * 3600_000)) {
      if (await sendChat(env, `🔴 *Atom (continua):* ${message}`)) s.last_sent = now;
    }
    await putState(env, s);
  } else if (s.firing || s.count) {
    if (s.firing) await sendChat(env, `✅ *Atom, resolvido:* ${s.message ?? key}`);
    await putState(env, { ...s, firing: 0, count: 0, since: null, message: null });
  }
}

/** Evento pontual (ex.: reinício): compara com o valor guardado e avisa uma vez. */
async function event(env: Env, key: string, value: string, changed: (prev: string) => string | null) {
  const s = await getState(env, key);
  if (s.meta != null) {
    const msg = changed(s.meta);
    if (msg) await sendChat(env, `🟠 *Atom:* ${msg}`);
  }
  await putState(env, { ...s, meta: value });
}

/** Roda a cada 5 min, depois do teste dos sistemas e da leitura ao vivo da VM. */
export async function evaluateAlerts(env: Env, live: Live | null, liveError: string | null, sites: CheckResult[]) {
  // ----- VM / Postgres -----
  if (env.HD_VM) {
    await rule(env, "vm:banco", !!liveError, `o Postgres da VM não está respondendo (${liveError ?? ""})`, 2);
  }
  if (live) {
    if (live.memTotal && live.memUsed != null) {
      const p = live.memUsed / live.memTotal, lim = num(env.ALERTA_RAM, 90) / 100;
      await rule(env, "vm:ram", p >= lim, `RAM da VM em ${pct(p)} (${gb(live.memUsed)} de ${gb(live.memTotal)})`, 2);
    }
    if (live.cpus && live.load1 != null) {
      const p = live.load1 / live.cpus, lim = num(env.ALERTA_CPU, 90) / 100;
      await rule(env, "vm:cpu", p >= lim, `CPU da VM sobrecarregada: carga ${live.load1} para ${live.cpus} núcleos`, 3);
    }
    const c = live.connections, limC = num(env.ALERTA_CONEXOES, 85) / 100;
    await rule(env, "vm:conexoes", c.total / c.max >= limC, `${c.total} conexões abertas no Postgres (máximo ${c.max})`, 2);

    const travadas = live.lentas.filter((q) => q.travada && q.segundos > 60);
    await rule(env, "vm:travas", travadas.length > 0,
      `${travadas.length} consulta(s) travada(s) há mais de 1 min (${[...new Set(travadas.map((q) => q.banco))].join(", ")})`, 2);

    if (live.uptimeSec != null) {
      await event(env, "evt:vm-reinicio", String(live.uptimeSec), (prev) =>
        live.uptimeSec! + 60 < Number(prev) ? `a VM reiniciou (está ligada há ${Math.round(live.uptimeSec! / 60)} min)` : null);
    }
    await event(env, "evt:pg-reinicio", live.pgStartedAt, (prev) =>
      prev !== live.pgStartedAt ? `o Postgres da VM reiniciou (${new Date(live.pgStartedAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })})` : null);
  }

  // ----- Disco (última medição de hora em hora) -----
  const disk = await env.DB.prepare(
    `SELECT metric, value FROM daily_metrics WHERE service = 'pg_vm' AND resource = '_servidor'
       AND metric IN ('diskUsed', 'diskTotal') AND date = (SELECT MAX(date) FROM daily_metrics WHERE service = 'pg_vm' AND metric = 'diskUsed')`,
  ).all<{ metric: string; value: number }>();
  const du = disk.results.find((r) => r.metric === "diskUsed")?.value, dt = disk.results.find((r) => r.metric === "diskTotal")?.value;
  if (du != null && dt) {
    const p = du / dt, lim = num(env.ALERTA_DISCO, 85) / 100;
    await rule(env, "vm:disco", p >= lim, `disco da VM em ${pct(p)} (livre: ${gb(dt - du)})`);
  }

  // ----- Sistemas fora do ar (2 testes seguidos = 10 min) -----
  for (const s of sites) {
    await rule(env, `site:${s.url}`, !s.ok, `${s.name} fora do ar (${s.erro ?? "sem resposta"}) · ${s.url}`, 2);
  }

  // ----- Limites da Cloudflare -----
  for (const u of await computeUsage(env)) {
    await rule(env, `cf:${u.service}:${u.metric}`, u.used > 0 && u.pct >= 0.9,
      `${u.label} em ${pct(u.pct)} do limite do plano`);
  }

  // ----- Coleta de hora em hora com falhas -----
  const last = await env.DB.prepare("SELECT errors FROM collect_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1")
    .first<{ errors: string }>();
  const errs = JSON.parse(last?.errors ?? "[]") as { step: string }[];
  await rule(env, "coleta", errs.length > 0, `a coleta de hora em hora falhou em: ${errs.map((e) => e.step).join(", ")}`, 2);
}

export async function activeAlerts(env: Env) {
  return (await env.DB.prepare("SELECT key, since, message FROM alert_state WHERE firing = 1 ORDER BY since").all<any>()).results;
}
