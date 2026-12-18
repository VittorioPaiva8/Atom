import { Client } from "pg";
import type { Env } from "./types";

/** Bindings Hyperdrive de cada banco (HDDB_*), criados pelo workflow a partir de ATOM_VM_BANCOS. */
export function bancoBindings(env: Env): Hyperdrive[] {
  return Object.entries(env as unknown as Record<string, unknown>)
    .filter(([k, v]) => k.startsWith("HDDB_") && v && typeof (v as any).connectionString === "string")
    .map(([, v]) => v as Hyperdrive);
}

/** Maiores tabelas de cada banco (tamanho, linhas, linhas mortas, último vacuum/analyze). Grava 1 foto por dia. */
export async function collectRaiox(env: Env) {
  const errors: { step: string; message: string }[] = [];
  const date = new Date().toISOString().slice(0, 10);
  const up = env.DB.prepare(
    `INSERT INTO table_stats (date, banco, esquema, tabela, total_bytes, linhas, mortas, ult_vacuum, ult_analyze)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (date, banco, esquema, tabela) DO UPDATE SET total_bytes = excluded.total_bytes, linhas = excluded.linhas,
       mortas = excluded.mortas, ult_vacuum = excluded.ult_vacuum, ult_analyze = excluded.ult_analyze`,
  );
  for (const hd of bancoBindings(env)) {
    const client = new Client({ connectionString: hd.connectionString, connectionTimeoutMillis: 15_000, statement_timeout: 20_000 });
    try {
      await client.connect();
      // não fica esperando trava de outra transação: desiste em 3 s
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '3s'");
      const r = await client.query(
        `SELECT current_database() AS banco, n.nspname AS esquema, c.relname AS tabela,
                pg_total_relation_size(c.oid)::text AS total,
                greatest(coalesce(s.n_live_tup, 0), c.reltuples, 0)::text AS linhas,
                coalesce(s.n_dead_tup, 0)::text AS mortas,
                greatest(s.last_vacuum, s.last_autovacuum)::text AS ult_vacuum,
                greatest(s.last_analyze, s.last_autoanalyze)::text AS ult_analyze
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           LEFT JOIN pg_stat_all_tables s ON s.relid = c.oid
          WHERE c.relkind IN ('r', 'p', 'm')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
          ORDER BY pg_total_relation_size(c.oid) DESC
          LIMIT 30`,
      );
      await client.query("COMMIT");
      if (r.rows.length) {
        await env.DB.batch(
          r.rows.map((x: any) =>
            up.bind(date, x.banco, x.esquema, x.tabela, Number(x.total), Number(x.linhas), Number(x.mortas), x.ult_vacuum, x.ult_analyze),
          ),
        );
      }
    } catch (e) {
      errors.push({ step: "raio-x", message: e instanceof Error ? e.message : String(e) });
    } finally {
      await client.end().catch(() => {});
    }
  }
  await env.DB.prepare("DELETE FROM table_stats WHERE date < ?")
    .bind(new Date(Date.now() - 120 * 86400_000).toISOString().slice(0, 10)).run();
  return errors;
}

/** Última foto de cada banco + crescimento desde a foto mais antiga dos últimos 30 dias. */
export async function raioxReport(env: Env) {
  const rows = await env.DB.prepare(
    `WITH ult AS (SELECT banco, MAX(date) AS d FROM table_stats GROUP BY banco),
          ini AS (SELECT banco, MIN(date) AS d FROM table_stats WHERE date >= ? GROUP BY banco)
     SELECT t.banco, t.esquema, t.tabela, t.total_bytes, t.linhas, t.mortas, t.ult_vacuum, t.ult_analyze, t.date,
            ini.d AS desde, a.total_bytes AS total_antes
       FROM table_stats t
       JOIN ult ON ult.banco = t.banco AND ult.d = t.date
       LEFT JOIN ini ON ini.banco = t.banco
       LEFT JOIN table_stats a ON a.banco = t.banco AND a.date = ini.d AND a.esquema = t.esquema AND a.tabela = t.tabela
      ORDER BY t.banco, t.total_bytes DESC`,
  ).bind(new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10)).all<any>();
  const bancos: Record<string, any> = {};
  for (const r of rows.results) {
    const b = (bancos[r.banco] ??= { banco: r.banco, data: r.date, desde: r.desde, tabelas: [] });
    b.tabelas.push({
      esquema: r.esquema, tabela: r.tabela, bytes: r.total_bytes, linhas: r.linhas, mortas: r.mortas,
      crescimento: r.total_antes == null ? null : r.total_bytes - r.total_antes,
      ultVacuum: r.ult_vacuum, ultAnalyze: r.ult_analyze,
    });
  }
  return { bancos: Object.values(bancos), configurado: bancoBindings(env).length };
}
