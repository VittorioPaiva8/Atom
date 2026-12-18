import { Client } from "pg";
import type { Env } from "./types";
import type { CollectError, InventoryRow, MetricRow } from "./cloudflare";

/**
 * Coleta de uso dos bancos Postgres:
 *  - pg_vm   → Postgres do servidor interno (VM), via Hyperdrive HD_VM (túnel + Service Token do Access)
 *  - pg_supa → Supabase, conexão direta com SUPABASE_DB_URL
 *
 * Grava, para cada banco: storageBytes (tamanho) e connections (conexões abertas);
 * e no recurso "_servidor": connections, maxConnections e storageBytes (soma de todos os bancos).
 * Supabase também grava fileBytes (arquivos do Storage), se o usuário tiver acesso a storage.objects.
 */

export const SERVER = "_servidor";

export type ServerSample = {
  service: string;
  mem_used: number | null;
  mem_total: number | null;
  load1: number | null;
  connections: number;
};

async function snapshot(connectionString: string, service: "pg_vm" | "pg_supa", label: string) {
  const metrics: MetricRow[] = [];
  const inventory: InventoryRow[] = [];
  let sample: ServerSample | null = null;
  const date = new Date().toISOString().slice(0, 10);
  const add = (resource: string, metric: string, value: number) =>
    metrics.push({ date, service, resource, metric, value: Number(value) || 0 });

  const client = new Client({ connectionString, connectionTimeoutMillis: 15_000, statement_timeout: 20_000 });
  await client.connect();
  try {
    const dbs = await client.query<{ datname: string; size: string }>(
      `SELECT datname, pg_database_size(datname)::text AS size
         FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname`,
    );
    const conns = await client.query<{ datname: string; n: string }>(
      `SELECT datname, count(*)::text AS n FROM pg_stat_activity
        WHERE datname IS NOT NULL AND backend_type = 'client backend' GROUP BY datname`,
    );
    const server = await client.query<{ max: string; total: string; version: string; started: string }>(
      `SELECT current_setting('max_connections') AS max,
              (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')::text AS total,
              current_setting('server_version') AS version,
              pg_postmaster_start_time()::text AS started`,
    );

    const byDb = new Map(conns.rows.map((r) => [r.datname, Number(r.n)]));
    let totalSize = 0;
    for (const d of dbs.rows) {
      const size = Number(d.size);
      totalSize += size;
      add(d.datname, "storageBytes", size);
      add(d.datname, "connections", byDb.get(d.datname) ?? 0);
      inventory.push({ service, resource_id: d.datname, name: d.datname, info: { servidor: label } });
    }

    const s = server.rows[0];
    add(SERVER, "storageBytes", totalSize);
    add(SERVER, "connections", Number(s.total));
    add(SERVER, "maxConnections", Number(s.max));
    const pgUptime = Math.max(0, (Date.now() - new Date(s.started).getTime()) / 1000);
    add(SERVER, "pgUptimeSec", pgUptime);

    // RAM, CPU e tempo ligado da máquina: função public.atom_sistema() criada pelo admin na VM (opcional)
    let sistema: any = null;
    if (service === "pg_vm") {
      try {
        sistema = (await client.query(`SELECT * FROM public.atom_sistema()`)).rows[0] ?? null;
      } catch {
        sistema = null; // função ainda não criada: segue só com os dados do Postgres
      }
    }
    if (sistema) {
      const total = Number(sistema.mem_total);
      const used = total - Number(sistema.mem_disponivel);
      add(SERVER, "memTotal", total);
      add(SERVER, "memUsed", used);
      add(SERVER, "load1", Number(sistema.carga_1min));
      add(SERVER, "cpus", Number(sistema.cpus));
      add(SERVER, "uptimeSec", Number(sistema.ligado_seg));
      sample = { service, mem_used: used, mem_total: total, load1: Number(sistema.carga_1min), connections: Number(s.total) };
    } else {
      sample = { service, mem_used: null, mem_total: null, load1: null, connections: Number(s.total) };
    }

    // Disco da partição dos dados: função public.atom_disco() (opcional)
    if (service === "pg_vm") {
      try {
        const d = (await client.query(`SELECT * FROM public.atom_disco()`)).rows[0];
        if (d) {
          const used = Number(d.disco_usado), free = Number(d.disco_livre);
          add(SERVER, "diskTotal", used + free); // como o df: usado + disponível
          add(SERVER, "diskUsed", used);
        }
      } catch {
        // função ainda não criada
      }
    }

    let fileBytes: number | null = null;
    if (service === "pg_supa") {
      try {
        const f = await client.query<{ b: string }>(
          `SELECT coalesce(sum((metadata->>'size')::bigint), 0)::text AS b FROM storage.objects`,
        );
        fileBytes = Number(f.rows[0].b);
        add(SERVER, "fileBytes", fileBytes);
      } catch {
        // sem permissão em storage.objects: segue sem essa métrica
      }
    }

    inventory.push({
      service, resource_id: SERVER, name: label,
      info: { servidor: label, versao: s.version, ligado_desde: s.started, bancos: dbs.rows.length, sistema: !!sistema },
    });
  } finally {
    await client.end().catch(() => {});
  }
  return { metrics, inventory, sample };
}

export async function collectPostgres(env: Env) {
  const metrics: MetricRow[] = [];
  const inventory: InventoryRow[] = [];
  const errors: CollectError[] = [];
  const samples: ServerSample[] = [];

  const jobs: [string, () => ReturnType<typeof snapshot>][] = [];
  if (env.HD_VM) jobs.push(["postgres-vm", () => snapshot(env.HD_VM!.connectionString, "pg_vm", "Servidor interno (VM)")]);
  if (env.SUPABASE_DB_URL) {
    jobs.push(["supabase", () => snapshot(env.SUPABASE_DB_URL!, "pg_supa", env.SUPABASE_NOME || "Supabase")]);
  }

  for (const [step, fn] of jobs) {
    try {
      const r = await fn();
      metrics.push(...r.metrics);
      inventory.push(...r.inventory);
      if (r.sample) samples.push(r.sample);
    } catch (e) {
      errors.push({ step, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { metrics, inventory, errors, samples };
}

/** Leitura instantânea da VM para o modo "Ao vivo" (sem gravar nada). */
export async function liveVm(env: Env) {
  if (!env.HD_VM) return null;
  const client = new Client({ connectionString: env.HD_VM.connectionString, connectionTimeoutMillis: 10_000, statement_timeout: 8_000 });
  await client.connect();
  try {
    const conns = await client.query<{ state: string | null; n: string }>(
      `SELECT state, count(*)::text AS n FROM pg_stat_activity WHERE backend_type = 'client backend' GROUP BY state`,
    );
    const byDb = await client.query<{ datname: string; n: string }>(
      `SELECT datname, count(*)::text AS n FROM pg_stat_activity
        WHERE backend_type = 'client backend' AND datname IS NOT NULL GROUP BY datname ORDER BY 2 DESC`,
    );
    const max = await client.query<{ m: string; started: string }>(
      `SELECT current_setting('max_connections') AS m, pg_postmaster_start_time()::text AS started`,
    );
    // Consultas rodando há mais de 2 s e quem está esperando trava (lock)
    const lentas = await client.query(
      `SELECT pid, datname AS banco, usename AS usuario, application_name AS app, state,
              extract(epoch FROM now() - query_start)::float AS segundos,
              wait_event_type AS espera, left(regexp_replace(query, '[[:space:]]+', ' ', 'g'), 300) AS sql,
              cardinality(pg_blocking_pids(pid)) AS bloqueado_por
         FROM pg_stat_activity
        WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()
          AND state <> 'idle' AND query_start < now() - interval '2 seconds'
        ORDER BY query_start
        LIMIT 20`,
    );
    let sistema: any = null;
    let cpu: any = null;
    try { sistema = (await client.query(`SELECT * FROM public.atom_sistema()`)).rows[0] ?? null; } catch {}
    try { cpu = (await client.query(`SELECT * FROM public.atom_cpu()`)).rows[0] ?? null; } catch {}

    const total = conns.rows.reduce((a, r) => a + Number(r.n), 0);
    const active = conns.rows.filter((r) => r.state === "active").reduce((a, r) => a + Number(r.n), 0);
    return {
      at: new Date().toISOString(),
      pgStartedAt: max.rows[0].started,
      lentas: lentas.rows.map((q: any) => ({
        pid: q.pid, banco: q.banco, usuario: q.usuario, app: q.app, estado: q.state,
        segundos: Number(q.segundos), espera: q.espera, sql: q.sql, travada: Number(q.bloqueado_por) > 0,
      })),
      connections: { total, active, idle: total - active, max: Number(max.rows[0].m), porBanco: byDb.rows.map((r) => ({ banco: r.datname, n: Number(r.n) })) },
      memTotal: sistema ? Number(sistema.mem_total) : null,
      memUsed: sistema ? Number(sistema.mem_total) - Number(sistema.mem_disponivel) : null,
      load1: sistema ? Number(sistema.carga_1min) : null,
      cpus: sistema ? Number(sistema.cpus) : null,
      uptimeSec: sistema ? Number(sistema.ligado_seg) : null,
      // contadores acumulados de CPU: o navegador calcula o % pela diferença entre duas leituras
      cpuTicks: cpu ? { total: Number(cpu.total), ocioso: Number(cpu.ocioso) } : null,
    };
  } finally {
    await client.end().catch(() => {});
  }
}
