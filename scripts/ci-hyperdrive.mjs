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

// Um Hyperdrive para o banco principal (HD_VM) e um por banco do raio-x (ATOM_VM_BANCOS: "alicerce,permutas,...")
const alvos = [{ nome: NAME, banco: e.ATOM_VM_DB_NAME || "postgres", binding: "HD_VM" }];
for (const b of (e.ATOM_VM_BANCOS || "").split(",").map((x) => x.trim()).filter(Boolean)) {
  if (!/^[A-Za-z0-9_-]+$/.test(b)) throw new Error(`Nome de banco inválido em ATOM_VM_BANCOS: ${b}`);
  alvos.push({ nome: `${NAME}-${b}`.toLowerCase(), banco: b, binding: `HDDB_${b.replace(/[^A-Za-z0-9]/g, "_")}` });
}

const existentes = await call("GET");
const bindings = [];
for (const a of alvos) {
  const body = {
    name: a.nome,
    origin: {
      scheme: "postgres",
      host: e.VM_DB_HOST,
      database: a.banco,
      user: e.ATOM_VM_DB_USER,
      password: e.ATOM_VM_DB_PASSWORD,
      access_client_id: e.VM_ACCESS_CLIENT_ID,
      access_client_secret: e.VM_ACCESS_CLIENT_SECRET,
    },
    caching: { disabled: true }, // números sempre atuais
    // O Atom faz poucas consultas: 5 conexões (o mínimo) bastam e não ocupam o Postgres da VM à toa
    origin_connection_limit: 5,
  };
  const found = existentes.find((c) => c.name === a.nome);
  let id;
  if (found) {
    id = found.id;
    await call("PUT", `/${id}`, body);
    console.log(`Hyperdrive ${a.nome} (banco ${a.banco}) atualizado.`);
  } else {
    id = (await call("POST", "", body)).id;
    console.log(`Hyperdrive ${a.nome} (banco ${a.banco}) criado.`);
  }
  bindings.push(`{ "binding": "${a.binding}", "id": "${id}" }`);
}

const file = "wrangler.jsonc";
let txt = readFileSync(file, "utf8").replace(/^  "hyperdrive": \[.*\],\n/m, "");
if (!txt.includes('  "assets":')) throw new Error('Não achei "assets" no wrangler.jsonc');
txt = txt.replace('  "assets":', `  "hyperdrive": [${bindings.join(", ")}],\n  "assets":`);
writeFileSync(file, txt);
