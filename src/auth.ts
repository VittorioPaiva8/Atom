import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "./types";

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

/**
 * Valida o JWT do Cloudflare Access (header Cf-Access-Jwt-Assertion).
 * Se ACCESS_TEAM/ACCESS_AUD não estiverem configurados, só libera em localhost.
 */
export async function isAuthorized(req: Request, env: Env): Promise<boolean> {
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD) {
    const host = new URL(req.url).hostname;
    return host === "localhost" || host === "127.0.0.1";
  }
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
