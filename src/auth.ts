import type { ConnectConfig } from "./config.js";
import { constantEqual, fingerprint } from "./crypto.js";
import { sha256Hex } from "./config.js";
import type { ApiKeyRow, ConnectStore, GatewayRow, ProjectRow } from "./store.js";

export type ApiAuth = { key: ApiKeyRow; project: ProjectRow };
export type GatewayAuth = { gateway: GatewayRow };

type HeaderLike = { headers: Record<string, string | string[] | undefined> };

function headerValue(req: HeaderLike | Request, name: string): string {
  const h = (req as { headers?: unknown }).headers as
    | { get?: (n: string) => string | null }
    | Record<string, string | string[] | undefined>
    | undefined;
  if (h && typeof (h as { get?: unknown }).get === "function") {
    return (h as { get: (n: string) => string | null }).get(name) ?? "";
  }
  const rec = (h ?? {}) as Record<string, string | string[] | undefined>;
  const v = rec[name.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

export function clientIp(req: HeaderLike | Request): string {
  const fwd = headerValue(req, "x-forwarded-for").split(",")[0]?.trim();
  return fwd || headerValue(req, "x-real-ip") || "unknown";
}

export function bearerToken(req: HeaderLike | Request): string {
  const h = headerValue(req, "authorization");
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

/** Authenticate an API key. Returns null on any failure (generic handling upstream). */
export async function authenticateApiKey(cfg: ConnectConfig, store: ConnectStore, req: HeaderLike | Request): Promise<ApiAuth | null> {
  const token = bearerToken(req);
  if (!token.startsWith("e302_")) return null;
  const key = await store.getApiKeyByHash(sha256Hex(token));
  if (!key || key.status !== "ACTIVE") return null;
  if (key.expiresAt && key.expiresAt <= new Date()) return null;
  if (key.ipAllowlist.length && !key.ipAllowlist.includes(clientIp(req))) return null;
  const project = await store.getProject(key.projectId);
  if (!project || project.suspendedAt) return null;
  void cfg;
  await store.touchApiKey(key.id);
  return { key, project };
}

/** Authenticate a gateway device credential (sent as Bearer e302_gw_...). */
export async function authenticateGateway(store: ConnectStore, req: HeaderLike | Request): Promise<GatewayAuth | null> {
  const token = bearerToken(req);
  if (!token.startsWith("e302_gw_")) return null;
  const gateway = await store.getGatewayByCredentialHash(sha256Hex(token));
  if (!gateway || gateway.revokedAt || gateway.status === "REVOKED") return null;
  return { gateway };
}

/** Admin token check (constant-time). Empty config means admin is disabled. */
export function isAdminRequest(cfg: ConnectConfig, req: HeaderLike | Request): boolean {
  const expected = cfg.adminToken;
  if (!expected || expected.length < 16) return false;
  const provided = headerValue(req, "x-admin-token") || bearerToken(req);
  return constantEqual(provided, expected);
}

export function ipHash(cfg: ConnectConfig, req: HeaderLike | Request): string {
  return fingerprint(cfg, "ip", clientIp(req));
}

export function requireScope(auth: ApiAuth, scope: string): boolean {
  return auth.key.scopes.includes(scope) || auth.key.scopes.includes("*");
}
