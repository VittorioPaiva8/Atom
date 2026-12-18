// Preenche o wrangler.jsonc com os valores reais na hora do deploy (usado pelo GitHub Actions).
// Uso: node scripts/ci-config.mjs <database_id>
// Lê do ambiente: CF_ACCOUNT_ID, CF_PLAN, ACCESS_TEAM, ACCESS_AUD.
import { readFileSync, writeFileSync } from "node:fs";

const file = "wrangler.jsonc";
const dbId = process.argv[2];
const env = process.env;

if (!dbId) throw new Error("Informe o database_id do D1");
if (!env.CF_ACCOUNT_ID) throw new Error("CF_ACCOUNT_ID vazio");

const plan = (env.CF_PLAN || "free").trim().toLowerCase();
if (plan !== "free" && plan !== "paid") throw new Error(`CF_PLAN inválido: ${plan} (use free ou paid)`);

// Só aceita valores simples, para não quebrar o arquivo
const safe = (name, v) => {
  v = (v || "").trim();
  if (!/^[A-Za-z0-9._-]*$/.test(v)) throw new Error(`${name} tem caracteres inválidos`);
  return v;
};

let txt = readFileSync(file, "utf8");
const set = (key, value) => {
  const re = new RegExp(`("${key}"\\s*:\\s*)"[^"]*"`);
  if (!re.test(txt)) throw new Error(`Chave ${key} não encontrada em ${file}`);
  txt = txt.replace(re, `$1"${value}"`);
};

set("database_id", safe("database_id", dbId));
set("CF_ACCOUNT_ID", safe("CF_ACCOUNT_ID", env.CF_ACCOUNT_ID));
set("CF_PLAN", plan);
set("ACCESS_TEAM", safe("ACCESS_TEAM", env.ACCESS_TEAM).replace(/\.cloudflareaccess\.com$/, ""));
set("ACCESS_AUD", safe("ACCESS_AUD", env.ACCESS_AUD));

writeFileSync(file, txt);
console.log(`wrangler.jsonc preenchido (plano ${plan}, Access ${env.ACCESS_TEAM && env.ACCESS_AUD ? "ligado" : "DESLIGADO"})`);
