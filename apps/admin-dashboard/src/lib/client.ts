"use client";

/**
 * Browser client for error302 Connect admin endpoints.
 * The admin token is held only in this browser tab (memory + sessionStorage)
 * and sent as a Bearer header to the Connect API. It is never compiled into
 * the bundle as a literal and this dashboard must only be deployed behind
 * your own access control (the token gates every admin route in Connect).
 */

export interface Overview {
  ok: boolean;
  today: {
    total: number;
    delivered: number;
    failed: number;
    queued: number;
    successPct: number | null;
    estimatedCostCents: number;
  };
  gateways: { total: number; live: number; paused: number };
  projects: number;
  audit: { action: string; entity: string; entityId: string; detail: string; createdAt: string }[];
}

export interface Gateway {
  id: string;
  deviceName: string;
  status: string;
  paused: boolean;
  dailyLimit: number;
  sentToday: number;
  batteryLevel: number | null;
  networkName: string | null;
  simLabel: string | null;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  slug: string;
  env: string;
  smsEnabled: boolean;
  otpEnabled: boolean;
  dailyLimit: number;
  suspendedAt: string | null;
}

export interface ApiKeyRow {
  id: string;
  projectId: string;
  label: string;
  prefix: string;
  scopes: string[];
  status: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface MessageRow {
  id: string;
  projectId: string;
  to: string;
  status: string;
  segments: number;
  retryCount: number;
  failureCode: string | null;
  createdAt: string;
  expiresAt: string;
  costCents: number;
}

const TOKEN_KEY = "e302-admin-token";
const BASE_KEY = "e302-connect-base";

export function storedToken(): string {
  try { return sessionStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; }
}
export function saveToken(token: string) {
  try { token ? sessionStorage.setItem(TOKEN_KEY, token) : sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}
export function storedBase(): string {
  try { return sessionStorage.getItem(BASE_KEY) ?? ""; } catch { return ""; }
}
export function saveBase(base: string) {
  try { base ? sessionStorage.setItem(BASE_KEY, base) : sessionStorage.removeItem(BASE_KEY); } catch { /* ignore */ }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const base = storedBase().replace(/\/$/, "");
  const token = storedToken();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

const post = (path: string, body?: unknown) =>
  call(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  health: () => call<{ ok: boolean }>("/v1/health"),
  overview: () => call<Overview>("/v1/admin/overview"),
  messages: () => call<{ messages: MessageRow[] }>("/v1/admin/messages"),
  gateways: () => call<{ gateways: Gateway[] }>("/v1/gateways"),
  pairGateway: (input: { projectId?: string; deviceName: string; dailyLimit?: number }) =>
    post("/v1/gateways/pair", input) as Promise<{ gateway: Gateway; deviceSecret: string; warning: string }>,
  gatewayAction: (id: string, action: "pause" | "resume" | "revoke") => post(`/v1/gateways/${id}/${action}`),
  projects: () => call<{ projects: Project[] }>("/v1/projects"),
  createProject: (input: { name: string; env: "TEST" | "LIVE"; dailyLimit?: number }) =>
    post("/v1/projects", input) as Promise<{ project: Project }>,
  setProjectSms: (id: string, enabled: boolean) => post(`/v1/projects/${id}/sms`, { enabled }),
  suspendProject: (id: string) => post(`/v1/projects/${id}/suspend`),
  apiKeys: () => call<{ apiKeys: ApiKeyRow[] }>("/v1/api-keys"),
  createApiKey: (input: { projectId: string; scopes?: string[]; label?: string }) =>
    post("/v1/api-keys", input) as Promise<{ apiKey: ApiKeyRow; secret: string; warning: string }>,
  revokeApiKey: (id: string) => call(`/v1/api-keys/${id}`, { method: "DELETE" }),
  usage: (projectId: string) => call(`/v1/usage`),
  prune: () => post("/v1/admin/prune"),
};
