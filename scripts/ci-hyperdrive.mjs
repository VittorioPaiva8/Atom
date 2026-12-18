// Cria (ou atualiza) o Hyperdrive "atom-vm" apontando para o Postgres do servidor interno (VM)
// e liga o binding HD_VM no wrangler.jsonc (só na cópia do deploy; o arquivo do repositório não muda).
// O banco fica atrás do Cloudflare Tunnel protegido por Access: o Hyperdrive entra com o Service Token.
// Ambiente: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, VM_DB_HOST, ATOM_VM_DB_NAME, ATOM_VM_DB_USER,
//           ATOM_VM_DB_PASSWORD, VM_ACCESS_CLIENT_ID, VM_ACCESS_CLIENT_SECRET
import { readFileSync, writeFileSync } from "node:fs";

const NAME = "atom-vm";
const e = process.env;
const base = `https://api.cloudflare.com/client/v4/accounts/${e.CLOUDFLARE_ACCOUNT_ID}/hyperdrive/configs`;

async function call(method, path = "", body) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${e.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.success === false) {
    const err = (j.errors ?? []).map((x) => `${x.code} ${x.message}`).join("; ") || res.status;
    throw new Error(`${method} hyperdrive${path} falhou: ${err}`);
  }
  return j.result;
}

const body = {
  name: NAME,
  origin: {
    scheme: "postgres",
    host: e.VM_DB_HOST,
    database: e.ATOM_VM_DB_NAME || "postgres",
    user: e.ATOM_VM_DB_USER,
    password: e.ATOM_VM_DB_PASSWORD,
    access_client_id: e.VM_ACCESS_CLIENT_ID,
    access_client_secret: e.VM_ACCESS_CLIENT_SECRET,
  },
  caching: { disabled: true }, // números sempre atuais
};

const found = (await call("GET")).find((c) => c.name === NAME);
let id;
if (found) {
  id = found.id;
  await call("PUT", `/${id}`, body);
  console.log(`Hyperdrive ${NAME} atualizado (${id}).`);
} else {
  id = (await call("POST", "", body)).id;
  console.log(`Hyperdrive ${NAME} criado (${id}).`);
}

const file = "wrangler.jsonc";
let txt = readFileSync(file, "utf8").replace(/^  "hyperdrive": \[.*\],\n/m, "");
if (!txt.includes('  "assets":')) throw new Error('Não achei "assets" no wrangler.jsonc');
txt = txt.replace('  "assets":', `  "hyperdrive": [{ "binding": "HD_VM", "id": "${id}" }],\n  "assets":`);
writeFileSync(file, txt);
