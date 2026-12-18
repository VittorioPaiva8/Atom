import type { Env } from "./types";

const API = "https://api.cloudflare.com/client/v4";

export type MetricRow = {
  date: string;
  service: string;
  resource: string;
  metric: string;
  value: number;
};

export type InventoryRow = {
  service: string;
  resource_id: string;
  name: string;
  info?: unknown;
};

export type CollectError = { step: string; message: string };

// ---------- HTTP helpers ----------

async function rest<T>(env: Env, path: string, perPage = 50): Promise<T[]> {
  const out: T[] = [];
  let page = 1;
  // Paginação simples (page/per_page). Para em 20 páginas por segurança.
  while (page <= 20) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await fetch(`${API}${path}${sep}page=${page}&per_page=${perPage}`, {
      headers: { Authorization: `Bearer ${env.CF_API_TOKEN}` },
    });
    const body = (await res.json()) as any;
    if (!res.ok || body.success === false) {
      throw new Error(`${res.status} ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
    }
    const result = Array.isArray(body.result) ? body.result : body.result?.buckets ?? [];
    out.push(...result);
    const info = body.result_info;
    if (!info || !info.total_pages || page >= info.total_pages) break;
    page++;
  }
  return out;
}

async function gql<T = any>(env: Env, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API}/graphql`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.CF_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as any;
  if (!res.ok || (body.errors && body.errors.length)) {
    throw new Error(`${res.status} ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
  }
  return body.data as T;
}

// ---------- R2: classificação de operações (Classe A / B / grátis) ----------

const R2_FREE = new Set(["DeleteObject", "DeleteObjects", "DeleteBucket", "AbortMultipartUpload"]);
const R2_CLASS_B = new Set([
  "HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption",
  "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration",
]);

function r2Class(action: string): "classA" | "classB" | null {
  if (R2_FREE.has(action)) return null;
  if (R2_CLASS_B.has(action)) return "classB";
  return "classA";
}

// ---------- Coleta ----------

/**
 * Coleta métricas diárias dos últimos `days` dias (incluindo hoje, UTC).
 * Cada etapa é independente: se o token não tiver permissão para um produto,
 * só aquela etapa falha e o erro é registrado.
 */
export async function collect(env: Env, days: number) {
  const metrics: MetricRow[] = [];
  const inventory: InventoryRow[] = [];
  const errors: CollectError[] = [];

  const end = new Date();
  const start = new Date(end.getTime() - (days - 1) * 86400_000);
  const vars = {
    account: env.CF_ACCOUNT_ID,
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };

  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      errors.push({ step: name, message: e instanceof Error ? e.message : String(e) });
    }
  };

  // ----- Zonas (sites): tráfego HTTP -----
  await step("zones", async () => {
    const zones = await rest<any>(env, `/zones?account.id=${env.CF_ACCOUNT_ID}`);
    for (const z of zones) {
      inventory.push({
        service: "zones", resource_id: z.id, name: z.name,
        info: { plan: z.plan?.name, status: z.status },
      });
    }
    // A API limita o número de zonas por consulta; vai em lotes de 10.
    for (let i = 0; i < zones.length; i += 10) {
      const tags = zones.slice(i, i + 10).map((z: any) => z.id);
      const data = await gql(env, /* GraphQL */ `
        query ($tags: [string!], $start: Date!, $end: Date!) {
          viewer {
            zones(filter: { zoneTag_in: $tags }) {
              zoneTag
              httpRequests1dGroups(limit: 100, filter: { date_geq: $start, date_leq: $end }) {
                dimensions { date }
                sum { requests bytes cachedRequests cachedBytes threats pageViews }
                uniq { uniques }
              }
            }
          }
        }`, { tags, start: vars.start, end: vars.end });
      for (const z of data.viewer.zones) {
        for (const g of z.httpRequests1dGroups) {
          const d = g.dimensions.date;
          const s = g.sum;
          const push = (metric: string, value: number) =>
            metrics.push({ date: d, service: "zones", resource: z.zoneTag, metric, value });
          push("requests", s.requests);
          push("bytes", s.bytes);
          push("cachedRequests", s.cachedRequests);
          push("cachedBytes", s.cachedBytes);
          push("threats", s.threats);
          push("pageViews", s.pageViews);
          push("uniques", g.uniq.uniques);
        }
      }
    }
  });

  // ----- Workers -----
  await step("workers", async () => {
    await step("workers:inventory", async () => {
      const scripts = await rest<any>(env, `/accounts/${env.CF_ACCOUNT_ID}/workers/scripts`);
      for (const s of scripts) {
        inventory.push({
          service: "workers", resource_id: s.id, name: s.id,
          info: { modified_on: s.modified_on, created_on: s.created_on },
        });
      }
    });
    const data = await gql(env, /* GraphQL */ `
      query ($account: string!, $start: Date!, $end: Date!) {
        viewer {
          accounts(filter: { accountTag: $account }) {
            workersInvocationsAdaptive(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date scriptName }
              sum { requests errors subrequests }
            }
          }
        }
      }`, vars);
    const acc = data.viewer.accounts[0];
    for (const g of acc?.workersInvocationsAdaptive ?? []) {
      const { date, scriptName } = g.dimensions;
      for (const m of ["requests", "errors", "subrequests"] as const) {
        metrics.push({ date, service: "workers", resource: scriptName, metric: m, value: g.sum[m] });
      }
    }
  });

  // ----- D1 -----
  await step("d1", async () => {
    await step("d1:inventory", async () => {
      const dbs = await rest<any>(env, `/accounts/${env.CF_ACCOUNT_ID}/d1/database`);
      for (const db of dbs) {
        inventory.push({
          service: "d1", resource_id: db.uuid, name: db.name,
          info: { created_at: db.created_at, version: db.version },
        });
      }
    });
    const data = await gql(env, /* GraphQL */ `
      query ($account: string!, $start: Date!, $end: Date!) {
        viewer {
          accounts(filter: { accountTag: $account }) {
            d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date databaseId }
              sum { readQueries writeQueries rowsRead rowsWritten }
            }
            d1StorageAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date databaseId }
              max { databaseSizeBytes }
            }
          }
        }
      }`, vars);
    const acc = data.viewer.accounts[0];
    for (const g of acc?.d1AnalyticsAdaptiveGroups ?? []) {
      const { date, databaseId } = g.dimensions;
      for (const m of ["readQueries", "writeQueries", "rowsRead", "rowsWritten"] as const) {
        metrics.push({ date, service: "d1", resource: databaseId, metric: m, value: g.sum[m] });
      }
    }
    for (const g of acc?.d1StorageAdaptiveGroups ?? []) {
      const { date, databaseId } = g.dimensions;
      metrics.push({ date, service: "d1", resource: databaseId, metric: "storageBytes", value: g.max.databaseSizeBytes });
    }
  });

  // ----- R2 -----
  await step("r2", async () => {
    await step("r2:inventory", async () => {
      const buckets = await rest<any>(env, `/accounts/${env.CF_ACCOUNT_ID}/r2/buckets`);
      for (const b of buckets) {
        inventory.push({
          service: "r2", resource_id: b.name, name: b.name,
          info: { location: b.location, creation_date: b.creation_date },
        });
      }
    });
    const data = await gql(env, /* GraphQL */ `
      query ($account: string!, $start: Date!, $end: Date!) {
        viewer {
          accounts(filter: { accountTag: $account }) {
            r2OperationsAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date bucketName actionType }
              sum { requests }
            }
            r2StorageAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date bucketName }
              max { payloadSize metadataSize objectCount }
            }
          }
        }
      }`, vars);
    const acc = data.viewer.accounts[0];
    const ops = new Map<string, MetricRow>();
    for (const g of acc?.r2OperationsAdaptiveGroups ?? []) {
      const { date, bucketName, actionType } = g.dimensions;
      const cls = r2Class(actionType);
      if (!cls) continue;
      const key = `${date}|${bucketName}|${cls}`;
      const row = ops.get(key) ?? { date, service: "r2", resource: bucketName, metric: cls, value: 0 };
      row.value += g.sum.requests;
      ops.set(key, row);
    }
    metrics.push(...ops.values());
    for (const g of acc?.r2StorageAdaptiveGroups ?? []) {
      const { date, bucketName } = g.dimensions;
      metrics.push({ date, service: "r2", resource: bucketName, metric: "storageBytes", value: g.max.payloadSize + g.max.metadataSize });
      metrics.push({ date, service: "r2", resource: bucketName, metric: "objects", value: g.max.objectCount });
    }
  });

  // ----- KV -----
  await step("kv", async () => {
    await step("kv:inventory", async () => {
      const nss = await rest<any>(env, `/accounts/${env.CF_ACCOUNT_ID}/storage/kv/namespaces`);
      for (const ns of nss) {
        inventory.push({ service: "kv", resource_id: ns.id, name: ns.title });
      }
    });
    const data = await gql(env, /* GraphQL */ `
      query ($account: string!, $start: Date!, $end: Date!) {
        viewer {
          accounts(filter: { accountTag: $account }) {
            kvOperationsAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date namespaceId actionType }
              sum { requests }
            }
            kvStorageAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
              dimensions { date namespaceId }
              max { byteCount keyCount }
            }
          }
        }
      }`, vars);
    const acc = data.viewer.accounts[0];
    const ops = new Map<string, MetricRow>();
    for (const g of acc?.kvOperationsAdaptiveGroups ?? []) {
      const { date, namespaceId, actionType } = g.dimensions;
      const metric = actionType === "read" ? "reads" : actionType === "write" ? "writes"
        : actionType === "delete" ? "deletes" : actionType === "list" ? "lists" : null;
      if (!metric) continue;
      const key = `${date}|${namespaceId}|${metric}`;
      const row = ops.get(key) ?? { date, service: "kv", resource: namespaceId, metric, value: 0 };
      row.value += g.sum.requests;
      ops.set(key, row);
    }
    metrics.push(...ops.values());
    for (const g of acc?.kvStorageAdaptiveGroups ?? []) {
      const { date, namespaceId } = g.dimensions;
      metrics.push({ date, service: "kv", resource: namespaceId, metric: "storageBytes", value: g.max.byteCount });
      metrics.push({ date, service: "kv", resource: namespaceId, metric: "keys", value: g.max.keyCount });
    }
  });

  // ----- Pages (só inventário + último deploy) -----
  await step("pages", async () => {
    const projects = await rest<any>(env, `/accounts/${env.CF_ACCOUNT_ID}/pages/projects`, 10);
    for (const p of projects) {
      const d = p.latest_deployment;
      inventory.push({
        service: "pages", resource_id: p.name, name: p.name,
        info: {
          subdomain: p.subdomain,
          domains: p.domains,
          last_deploy: d?.created_on,
          last_status: d?.latest_stage?.status,
          branch: d?.deployment_trigger?.metadata?.branch,
        },
      });
    }
  });

  return { metrics, inventory, errors };
}
