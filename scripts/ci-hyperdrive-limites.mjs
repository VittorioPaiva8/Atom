// Aplica o limite de conexões (origin_connection_limit) nos Hyperdrives da conta, conforme hyperdrive-limites.json.
// Usa PATCH: muda só o limite, sem tocar no resto da configuração de cada sistema.
import { readFileSync } from "node:fs";

const e = process.env;
const base = `https://api.cloudflare.com/client/v4/accounts/${e.CLOUDFLARE_ACCOUNT_ID}/hyperdrive/configs`;
const cfg = JSON.parse(readFileSync("hyperdrive-limites.json", "utf8"));

async function call(method, path = "", body) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${e.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.success === false) throw new Error(`${method} ${path}: ${(j.errors ?? []).map((x) => `${x.code} ${x.message}`).join("; ") || res.status}`);
  return j.result;
}

function alvo(nome) {
  if (cfg.limites[nome] != null) return cfg.limites[nome];
  if (nome.startsWith("atom-vm")) return cfg.atom;
  if (/teste/i.test(nome)) return cfg.teste;
  return null;
}

const linhas = [];
let falhas = 0;
for (const c of await call("GET")) {
  const atual = c.origin_connection_limit ?? null;
  const novo = alvo(c.name);
  if (novo == null) { linhas.push(`| ${c.name} | ${atual ?? "padrão"} | (não mexido) |`); continue; }
  if (atual === novo) { linhas.push(`| ${c.name} | ${atual} | ok |`); continue; }
  try {
    await call("PATCH", `/${c.id}`, { origin_connection_limit: novo });
    linhas.push(`| ${c.name} | ${atual ?? "padrão"} | **${novo}** |`);
  } catch (err) {
    falhas++;
    linhas.push(`| ${c.name} | ${atual ?? "padrão"} | ERRO: ${err.message} |`);
  }
}
const tabela = ["| Hyperdrive | Antes | Agora |", "|---|---|---|", ...linhas].join("\n");
console.log(tabela);
if (e.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(e.GITHUB_STEP_SUMMARY, `### Limite de conexões dos Hyperdrives\n\n${tabela}\n`);
}
if (falhas) process.exit(1);
