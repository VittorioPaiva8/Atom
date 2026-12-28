import type { Env } from "./types";
import { cycleStart } from "./usage";

/** Acha o banco da VM de um sistema: mapa manual (ATOM_MAPA "permuta=permutas,..."), nome igual, plural ou prefixo. */
async function bancoDoSistema(env: Env, nome: string): Promise<string | null> {
  const mapa = Object.fromEntries(
    (env.ATOM_MAPA ?? "").split(",").map((x) => x.split("=").map((y) => y.trim())).filter((x) => x.length === 2 && x[0]),
  );
  if (mapa[nome]) return mapa[nome];
  const bancos = (await env.DB.prepare(
    "SELECT resource_id AS b FROM inventory WHERE service = 'pg_vm' AND resource_id <> '_servidor'",
  ).all<{ b: string }>()).results.map((r) => r.b);
  const n = nome.toLowerCase();
  return (
    bancos.find((b) => b.toLowerCase() === n) ??
    bancos.find((b) => b.toLowerCase() === n + "s" || b.toLowerCase() + "s" === n) ??
    bancos.find((b) => b.toLowerCase().startsWith(n) || n.startsWith(b.toLowerCase())) ??
    null
  );
}

/** Uso de um sistema só: Worker, banco e disponibilidade. */
export async function sistemaReport(env: Env, nome: string, dias: number) {
  const db = env.DB;
  const from = new Date(Date.now() - (dias - 1) * 86400_000).toISOString().slice(0, 10);
  const monthStart = cycleStart(env);

  // Worker: requisições, erros e subrequisições por dia
  const wk = (await db.prepare(
    `SELECT date, metric, SUM(value) AS v FROM daily_metrics
      WHERE service = 'workers' AND resource = ? AND date >= ? GROUP BY date, metric ORDER BY date`,
  ).bind(nome, from).all<{ date: string; metric: string; v: number }>()).results;
  const wkMes = (await db.prepare(
    `SELECT metric, SUM(value) AS v FROM daily_metrics WHERE service = 'workers' AND resource = ? AND date >= ? GROUP BY metric`,
  ).bind(nome, monthStart).all<{ metric: string; v: number }>()).results;
  const inv = await db.prepare("SELECT info FROM inventory WHERE service = 'workers' AND resource_id = ?").bind(nome).first<{ info: string }>();

  // Disponibilidade e tempo de resposta (sites com esse nome)
  const sites = (await db.prepare("SELECT url FROM monitored_sites WHERE name = ?").bind(nome).all<{ url: string }>()).results.map((r) => r.url);
  let site: any = null, resposta: any[] = [], quedas: any[] = [];
  if (sites.length) {
    const ph = sites.map(() => "?").join(",");
    const d1 = new Date(Date.now() - 86400_000).toISOString(), d7 = new Date(Date.now() - 7 * 86400_000).toISOString();
    site = await db.prepare(
      `SELECT (SELECT ok FROM site_checks WHERE url IN (${ph}) ORDER BY at DESC LIMIT 1) AS ok,
              (SELECT ms FROM site_checks WHERE url IN (${ph}) ORDER BY at DESC LIMIT 1) AS ms,
              (SELECT AVG(ok) FROM site_checks WHERE url IN (${ph}) AND at >= ?) AS up24,
              (SELECT AVG(ok) FROM site_checks WHERE url IN (${ph}) AND at >= ?) AS up7`,
    ).bind(...sites, ...sites, ...sites, d1, ...sites, d7).first();
    site = { ...site, urls: sites };
    resposta = (await db.prepare(
      `SELECT substr(at, 1, 10) AS date, AVG(CASE WHEN ok = 1 THEN ms END) AS ms, AVG(ok) AS up
         FROM site_checks WHERE url IN (${ph}) AND at >= ? GROUP BY 1 ORDER BY 1`,
    ).bind(...sites, from).all()).results;
    quedas = (await db.prepare(
      `SELECT at, status, erro FROM site_checks WHERE url IN (${ph}) AND ok = 0 ORDER BY at DESC LIMIT 10`,
    ).bind(...sites).all()).results;
  }

  // Banco da VM
  const banco = await bancoDoSistema(env, nome);
  let bancoInfo: any = null;
  if (banco) {
    const serie = (await db.prepare(
      `SELECT date, metric, value AS v FROM daily_metrics
        WHERE service = 'pg_vm' AND resource = ? AND metric IN ('storageBytes', 'connections') AND date >= ? ORDER BY date`,
    ).bind(banco, from).all<{ date: string; metric: string; v: number }>()).results;
    const tabelas = (await db.prepare(
      `SELECT esquema, tabela, total_bytes AS bytes, linhas, mortas, ult_vacuum AS ultVacuum FROM table_stats
        WHERE banco = ? AND date = (SELECT MAX(date) FROM table_stats WHERE banco = ?) ORDER BY total_bytes DESC LIMIT 10`,
    ).bind(banco, banco).all()).results;
    const tamanho = serie.filter((r) => r.metric === "storageBytes");
    bancoInfo = {
      nome: banco,
      tamanho: tamanho.map((r) => ({ date: r.date, value: r.v })),
      conexoes: serie.filter((r) => r.metric === "connections").map((r) => ({ date: r.date, value: r.v })),
      tamanhoAtual: tamanho.at(-1)?.v ?? null,
      crescimento: tamanho.length > 1 ? tamanho.at(-1)!.v - tamanho[0].v : null,
      tabelas,
    };
  }

  return {
    nome, dias, from,
    worker: {
      serie: wk,
      mes: Object.fromEntries(wkMes.map((r) => [r.metric, r.v])),
      info: inv ? JSON.parse(inv.info ?? "null") : null,
      existe: !!inv,
    },
    site, resposta, quedas,
    banco: bancoInfo,
  };
}
