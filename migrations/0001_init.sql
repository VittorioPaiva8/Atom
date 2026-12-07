-- Métricas diárias por serviço / recurso
CREATE TABLE IF NOT EXISTS daily_metrics (
  date       TEXT NOT NULL,          -- AAAA-MM-DD (UTC)
  service    TEXT NOT NULL,          -- zones | workers | d1 | r2 | kv
  resource   TEXT NOT NULL,          -- id do recurso (zoneTag, script, databaseId, bucket, namespace)
  metric     TEXT NOT NULL,          -- requests, rowsRead, storageBytes ...
  value      REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (date, service, resource, metric)
);
CREATE INDEX IF NOT EXISTS idx_metrics_service_metric ON daily_metrics (service, metric, date);

-- Inventário: nomes e detalhes dos recursos
CREATE TABLE IF NOT EXISTS inventory (
  service     TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  info        TEXT,                  -- JSON
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (service, resource_id)
);

-- Histórico de execuções do coletor
CREATE TABLE IF NOT EXISTS collect_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  ok          INTEGER,
  rows        INTEGER,
  errors      TEXT                   -- JSON: [{ step, message }]
);
