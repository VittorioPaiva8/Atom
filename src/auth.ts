import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "./types";

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

export const SESSION_COOKIE = "atom_sessao";
export const SESSION_HOURS = 12;

const enc = new TextEncoder();

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Comparação em tempo constante (compara os HMACs, que têm o mesmo tamanho). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const k = "atom-compare";
  const [x, y] = await Promise.all([hmac(k, a), hmac(k, b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0 && x.length === y.length;
}

/** A sessão é assinada com a própria senha: trocar a senha derruba todas as sessões. */
export async function createSession(env: Env): Promise<string> {
  const exp = Date.now() + SESSION_HOURS * 3600_000;
  return `${exp}.${await hmac(env.ADMIN_PASSWORD, `sessao:${exp}`)}`;
}

export async function checkPassword(env: Env, password: string): Promise<boolean> {
  return !!env.ADMIN_PASSWORD && (await safeEqual(password, env.ADMIN_PASSWORD));
}

function readCookie(req: Request, name: string): string | null {
  const all = req.headers.get("Cookie") ?? "";
  for (const part of all.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function validSession(req: Request, env: Env): Promise<boolean> {
  const value = readCookie(req, SESSION_COOKIE);
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, await hmac(env.ADMIN_PASSWORD, `sessao:${exp}`));
}

async function validAccess(req: Request, env: Env): Promise<boolean> {
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return false;
  const issuer = `https://${env.ACCESS_TEAM}.cloudflareaccess.com`;
  jwks ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  try {
    await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD });
    return true;
  } catch {
    return false;
  }
}

/** Qual forma de login está ligada. */
export function authMode(env: Env): "senha" | "access" | "local" {
  if (env.ADMIN_PASSWORD) return "senha";
  if (env.ACCESS_TEAM && env.ACCESS_AUD) return "access";
  return "local";
}

/**
 * Autoriza a requisição:
 * - com ADMIN_PASSWORD: sessão de login com senha (cookie assinado), ou Access se também estiver configurado;
 * - só com ACCESS_TEAM/ACCESS_AUD: JWT do Cloudflare Access;
 * - sem nada: só libera em localhost.
 */
export async function isAuthorized(req: Request, env: Env): Promise<boolean> {
  const mode = authMode(env);
  if (mode === "local") {
    const host = new URL(req.url).hostname;
    return host === "localhost" || host === "127.0.0.1";
  }
  if (env.ADMIN_PASSWORD && (await validSession(req, env))) return true;
  if (env.ACCESS_TEAM && env.ACCESS_AUD) return validAccess(req, env);
  return false;
}
