import type { Env } from "./types";

const API = "https://api.cloudflare.com/client/v4";

async function cf(env: Env, path: string): Promise<any> {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${env.CF_API_TOKEN}` } });
  const j = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || j.success === false) throw new Error(`${res.status} ${JSON.stringify(j.errors ?? j).slice(0, 200)}`);
  return j.result;
}

/**
 * Descobre os endereços dos sistemas: domínios próprios dos Workers e o workers.dev de cada Worker
 * que tem o workers.dev ligado. Mais a lista manual ATOM_SITES (URLs separadas por vírgula).
 * Roda na coleta de hora em hora.
 */
export async function discoverSites(env: Env): Promise<{ url: string; name: string; origem: string }[]> {
  const out = new Map<string, { url: string; name: string; origem: string }>();
  const acc = env.CF_ACCOUNT_ID;

  // lista manual primeiro: vale mesmo se a API da Cloudflare falhar
  for (const raw of (env.ATOM_SITES ?? "").split(",").map((x: string) => x.trim()).filter(Boolean)) {
    const url = raw.startsWith("http") ? raw : `https://${raw}`;
    out.set(url, { url, name: new URL(url).hostname.split(".")[0], origem: "manual" });
  }

  let sub: string | undefined, scripts: any[] = [], domains: any[] = [];
  try {
    sub = (await cf(env, `/accounts/${acc}/workers/subdomain`))?.subdomain;
    scripts = (await cf(env, `/accounts/${acc}/workers/scripts`)) ?? [];
    domains = (await cf(env, `/accounts/${acc}/workers/domains`).catch(() => [])) ?? [];
  } catch (e) {
    if (out.size) await saveSites(env, [...out.values()]);
    throw e;
  }

  const withDomain = new Set<string>();
  for (const d of domains) {
    if (!d.hostname) continue;
    withDomain.add(d.service);
    out.set(`https://${d.hostname}/`, { url: `https://${d.hostname}/`, name: d.service ?? d.hostname, origem: "dominio" });
  }
  if (sub) {
    await Promise.all(
      scripts.map(async (s) => {
        const name = s.id as string;
        if (withDomain.has(name)) return; // já testado pelo domínio próprio
        const st = await cf(env, `/accounts/${acc}/workers/scripts/${name}/subdomain`).catch(() => null);
        if (st && st.enabled === false) return;
        const url = `https://${name}.${sub}.workers.dev/`;
        out.set(url, { url, name, origem: "workers.dev" });
      }),
    );
  }
  return [...out.values()];
}

export async function saveSites(env: Env, sites: { url: string; name: string; origem: string }[]) {
  if (!sites.length) return;
  const now = new Date().toISOString();
  const up = env.DB.prepare(
    `INSERT INTO monitored_sites (url, name, origem, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (url) DO UPDATE SET name = excluded.name, origem = excluded.origem, updated_at = excluded.updated_at`,
  );
  await env.DB.batch([
    ...sites.map((s) => up.bind(s.url, s.name, s.origem, now)),
    // some o que não foi visto há 2 dias (Worker apagado)
    env.DB.prepare("DELETE FROM monitored_sites WHERE updated_at < ?").bind(new Date(Date.now() - 2 * 86400_000).toISOString()),
  ]);
}

export type CheckResult = { url: string; name: string; ok: boolean; status: number | null; ms: number; erro: string | null };

/** Testa cada sistema (GET, 10 s de limite). Fora do ar = erro de rede, tempo esgotado ou HTTP 5xx. */
export async function checkSites(env: Env): Promise<CheckResult[]> {
  const sites = (await env.DB.prepare("SELECT url, name FROM monitored_sites").all<{ url: string; name: string }>()).results;
  const at = new Date().toISOString();
  const results = await Promise.all(
    sites.map(async (s): Promise<CheckResult> => {
      const t0 = Date.now();
      try {
        const res = await fetch(s.url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Atom-monitor" } });
        await res.body?.cancel();
        const ok = res.status < 500;
        return { url: s.url, name: s.name, ok, status: res.status, ms: Date.now() - t0, erro: ok ? null : `HTTP ${res.status}` };
      } catch (e) {
        return { url: s.url, name: s.name, ok: false, status: null, ms: Date.now() - t0, erro: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  if (results.length) {
    const ins = env.DB.prepare("INSERT INTO site_checks (at, url, ok, status, ms, erro) VALUES (?, ?, ?, ?, ?, ?)");
    await env.DB.batch([
      ...results.map((r) => ins.bind(at, r.url, r.ok ? 1 : 0, r.status, r.ms, r.erro)),
      env.DB.prepare("DELETE FROM site_checks WHERE at < ?").bind(new Date(Date.now() - 31 * 86400_000).toISOString()),
    ]);
  }
  return results;
}
