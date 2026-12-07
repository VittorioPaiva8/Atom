// Gera dados FICTÍCIOS para testar a interface localmente (npm run seed:local).
// Nunca roda em produção: só escreve no D1 local do wrangler dev.
const days = 45;
const now = new Date().toISOString();
const rows = [];
const inv = [];
const rnd = (a, b) => a + Math.random() * (b - a);
const add = (date, service, resource, metric, value) =>
  rows.push(`('${date}','${service}','${resource}','${metric}',${Math.round(value)},'${now}')`);
const res = {
  zones: [["z1", "exemplo.com.br"], ["z2", "app.exemplo.com.br"]],
  workers: [["api", "api"], ["cron-jobs", "cron-jobs"], ["atom", "atom"]],
  d1: [["db1", "producao"], ["db2", "atom"]],
  r2: [["arquivos", "arquivos"], ["backups", "backups"]],
  kv: [["kv1", "SESSIONS"], ["kv2", "CONFIG"]],
};
for (const [s, list] of Object.entries(res)) for (const [id, name] of list) inv.push(`('${s}','${id}','${name}','{}','${now}')`);
inv.push(`('pages','site','site','{"last_deploy":"${now}","last_status":"success","branch":"main"}','${now}')`);
for (let i = days - 1; i >= 0; i--) {
  const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
  const wk = [0, 6].includes(new Date(d).getUTCDay()) ? 0.5 : 1;
  const growth = 1 + (days - i) / days;
  add(d, "zones", "z1", "requests", rnd(30e3, 45e3) * wk * growth);
  add(d, "zones", "z1", "cachedRequests", rnd(15e3, 25e3) * wk);
  add(d, "zones", "z1", "bytes", rnd(1.5e9, 2.5e9) * wk);
  add(d, "zones", "z1", "cachedBytes", rnd(0.8e9, 1.4e9) * wk);
  add(d, "zones", "z1", "threats", rnd(10, 120));
  add(d, "zones", "z1", "pageViews", rnd(4e3, 7e3) * wk);
  add(d, "zones", "z2", "requests", rnd(8e3, 14e3) * wk);
  add(d, "zones", "z2", "bytes", rnd(2e8, 4e8) * wk);
  add(d, "workers", "api", "requests", rnd(40e3, 60e3) * wk * growth);
  add(d, "workers", "api", "errors", rnd(5, 80));
  add(d, "workers", "cron-jobs", "requests", 1440);
  add(d, "workers", "atom", "requests", rnd(20, 90));
  add(d, "d1", "db1", "rowsRead", rnd(1e6, 3e6) * wk);
  add(d, "d1", "db1", "rowsWritten", rnd(20e3, 60e3) * wk);
  add(d, "d1", "db1", "storageBytes", 1.2e9 + (days - i) * 8e6);
  add(d, "d1", "db2", "storageBytes", 2e6 + (days - i) * 1e5);
  add(d, "r2", "arquivos", "storageBytes", 3.1e9 + (days - i) * 2e7);
  add(d, "r2", "arquivos", "objects", 12000 + (days - i) * 40);
  add(d, "r2", "backups", "storageBytes", 4.4e9 + (days - i) * 3e7);
  add(d, "r2", "backups", "objects", 300 + (days - i));
  add(d, "r2", "arquivos", "classA", rnd(2e3, 6e3));
  add(d, "r2", "arquivos", "classB", rnd(20e3, 50e3));
  add(d, "kv", "kv1", "reads", rnd(50e3, 85e3) * wk);
  add(d, "kv", "kv1", "writes", rnd(200, 600) * wk);
  add(d, "kv", "kv1", "storageBytes", 4e7);
  add(d, "kv", "kv1", "keys", 5200);
}
console.log(`DELETE FROM daily_metrics; DELETE FROM inventory; DELETE FROM collect_runs;
INSERT INTO daily_metrics (date,service,resource,metric,value,updated_at) VALUES ${rows.join(",")};
INSERT INTO inventory (service,resource_id,name,info,updated_at) VALUES ${inv.join(",")};
INSERT INTO collect_runs (started_at,finished_at,ok,rows,errors) VALUES ('${now}','${now}',1,${rows.length},'[]');`);
