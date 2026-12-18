-- Tentativas de login com senha que falharam (para bloquear força bruta)
CREATE TABLE IF NOT EXISTS login_failures (
  ip         TEXT NOT NULL,
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_failures_ip ON login_failures (ip, at);
