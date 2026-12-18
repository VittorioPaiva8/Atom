-- Amostras de hora em hora do servidor (RAM, CPU, conexões) para calcular médias e picos do dia
CREATE TABLE IF NOT EXISTS server_samples (
  at          TEXT NOT NULL,   -- ISO (UTC)
  service     TEXT NOT NULL,   -- pg_vm | pg_supa
  mem_used    REAL,
  mem_total   REAL,
  load1       REAL,
  connections REAL
);
CREATE INDEX IF NOT EXISTS idx_server_samples ON server_samples (service, at);
