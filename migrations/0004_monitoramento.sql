-- Sistemas monitorados (descobertos dos Workers da conta + lista manual)
CREATE TABLE IF NOT EXISTS monitored_sites (
  url        TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  origem     TEXT NOT NULL,          -- workers.dev | dominio | manual
  updated_at TEXT NOT NULL
);

-- Resultado de cada teste (a cada 5 min)
CREATE TABLE IF NOT EXISTS site_checks (
  at     TEXT NOT NULL,
  url    TEXT NOT NULL,
  ok     INTEGER NOT NULL,
  status INTEGER,
  ms     INTEGER,
  erro   TEXT
);
CREATE INDEX IF NOT EXISTS idx_site_checks ON site_checks (url, at);

-- Estado dos alertas (para avisar só quando muda e não repetir)
CREATE TABLE IF NOT EXISTS alert_state (
  key       TEXT PRIMARY KEY,
  firing    INTEGER NOT NULL DEFAULT 0,
  count     INTEGER NOT NULL DEFAULT 0,  -- verificações seguidas com problema
  since     TEXT,
  last_sent TEXT,
  message   TEXT,
  meta      TEXT
);

-- Raio-x: maiores tabelas de cada banco, por dia
CREATE TABLE IF NOT EXISTS table_stats (
  date         TEXT NOT NULL,
  banco        TEXT NOT NULL,
  esquema      TEXT NOT NULL,
  tabela       TEXT NOT NULL,
  total_bytes  REAL,
  linhas       REAL,
  mortas       REAL,
  ult_vacuum   TEXT,
  ult_analyze  TEXT,
  PRIMARY KEY (date, banco, esquema, tabela)
);
