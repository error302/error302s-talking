import { randomUUID } from "node:crypto";

/**
 * Store contract. Two implementations exist:
 *  - MemoryStore: used in dev/tests when DATABASE_URL is unset. Single-process only.
 *  - PrismaStore (store-prisma.ts): PostgreSQL-backed for real deployments.
 * The delivery logic (delivery.ts) depends only on this interface, so the same
 * OTP/queue rules run in both worlds and are unit-testable without a database.
 */

export type ProjectRow = {
  id: string; organizationId: string; name: string; slug: string;
  env: "TEST" | "LIVE"; smsEnabled: boolean; otpEnabled: boolean;
  dailyLimit: number; perPhoneDailyLimit: number; suspendedAt: Date | null;
  createdAt: Date;
};
export type ApiKeyRow = {
  id: string; projectId: string; prefix: string; secretHash: string; label: string;
  scopes: string[]; status: "ACTIVE" | "REVOKED" | "EXPIRED"; expiresAt: Date | null;
  lastUsedAt: Date | null; ipAllowlist: string[]; createdAt: Date; revokedAt: Date | null;
};
export type GatewayRow = {
  id: string; projectId: string | null; deviceName: string; credentialHash: string;
  status: "PENDING" | "ACTIVE" | "PAUSED" | "REVOKED";
  simLabel: string; networkName: string; subscriptionId: number | null;
  dailyLimit: number; sentToday: number; sentTodayDate: string; paused: boolean;
  batteryLevel: number | null; appVersion: string; lastHeartbeatAt: Date | null;
  pairedAt: Date | null; revokedAt: Date | null; createdAt: Date;
};
export type MessageStatus = "QUEUED" | "ASSIGNED" | "PROCESSING" | "SUBMITTED" | "DELIVERED" | "FAILED" | "EXPIRED" | "CANCELLED" | "UNKNOWN";
export type MessageRow = {
  id: string; projectId: string; gatewayId: string | null; idempotencyKey: string;
  toPhone: string; fromLabel: string; bodyCiphertext: string; bodyPreviewHash: string;
  segments: number; priority: number; status: MessageStatus; claimToken: string | null;
  claimedAt: Date | null; claimExpiresAt: Date | null; retryCount: number; nextRetryAt: Date | null;
  expiresAt: Date; submittedAt: Date | null; deliveredAt: Date | null; failedAt: Date | null;
  failureCode: string; failureDetail: string; costCents: number; createdAt: Date; updatedAt: Date;
};
export type OtpRow = {
  id: string; projectId: string; phone: string; purpose: string; appKey: string;
  sessionRef: string; destinationKey: string; codeHash: string; messageId: string | null;
  status: "PENDING" | "VERIFIED" | "CONSUMED" | "EXPIRED" | "CANCELLED" | "LOCKED";
  attempts: number; maxAttempts: number; expiresAt: Date; consumedAt: Date | null;
  verifiedAt: Date | null; createdAt: Date;
};
export type AttemptOutcome = "CLAIMED" | "SENT" | "DELIVERY_CONFIRMED" | "FAILED" | "UNKNOWN";
/** One mapping, used by every store. Message outcomes use SMS words;
 *  the AttemptOutcome names are the stored words. */
export function attemptOutcomeFor(outcome: string): AttemptOutcome {
  if (outcome === "SUBMITTED") return "SENT";
  if (outcome === "DELIVERED") return "DELIVERY_CONFIRMED";
  if (outcome === "CLAIMED" || outcome === "SENT" || outcome === "DELIVERY_CONFIRMED" || outcome === "FAILED" || outcome === "UNKNOWN") return outcome;
  throw new Error(`Unknown attempt outcome: ${outcome}`);
}

export type HeartbeatRow = {
  id: string; gatewayId: string; batteryLevel: number | null; networkName: string;
  simLabel: string; queuedLocal: number; submitted: number; delivered: number; failed: number;
  paused: boolean; appVersion: string; createdAt: Date;
};
export type AuditRow = {
  id: string; actorType: string; actorId: string; projectId: string | null; action: string;
  entity: string; entityId: string; detail: string; ipHash: string; createdAt: Date;
};

export interface ConnectStore {
  kind: "memory" | "prisma";
  createProject(input: { organizationId: string; name: string; slug: string; env: "TEST" | "LIVE"; dailyLimit?: number }): Promise<ProjectRow>;
  getProject(id: string): Promise<ProjectRow | null>;
  getProjectBySlug(slug: string): Promise<ProjectRow | null>;
  listProjects(): Promise<ProjectRow[]>;
  suspendProject(id: string): Promise<void>;
  setProjectSms(id: string, enabled: boolean): Promise<void>;

  createApiKey(input: { projectId: string; prefix: string; secretHash: string; label: string; scopes: string[]; expiresAt: Date | null; ipAllowlist: string[] }): Promise<ApiKeyRow>;
  getApiKeyByHash(secretHash: string): Promise<ApiKeyRow | null>;
  listApiKeys(projectId?: string): Promise<ApiKeyRow[]>;
  revokeApiKey(id: string): Promise<void>;
  touchApiKey(id: string): Promise<void>;

  createGateway(input: { projectId: string | null; deviceName: string; credentialHash: string; dailyLimit?: number }): Promise<GatewayRow>;
  getGateway(id: string): Promise<GatewayRow | null>;
  getGatewayByCredentialHash(hash: string): Promise<GatewayRow | null>;
  listGateways(): Promise<GatewayRow[]>;
  updateGateway(id: string, patch: Partial<GatewayRow>): Promise<GatewayRow | null>;
  addHeartbeat(h: Omit<HeartbeatRow, "id" | "createdAt">): Promise<void>;
  listHeartbeats(gatewayId: string, limit?: number): Promise<HeartbeatRow[]>;

  createMessage(m: Omit<MessageRow, "id" | "createdAt" | "updatedAt">): Promise<MessageRow>;
  getMessage(id: string): Promise<MessageRow | null>;
  getMessageByIdempotency(projectId: string, key: string): Promise<MessageRow | null>;
  listMessages(opts?: { projectId?: string; status?: MessageStatus; limit?: number }): Promise<MessageRow[]>;
  /** Atomic claim: only one gateway can win a message. Returns claimed row or null. */
  claimNextMessage(gatewayId: string, claimToken: string, claimSeconds: number, now: Date): Promise<MessageRow | null>;
  updateMessage(id: string, patch: Partial<MessageRow>): Promise<MessageRow | null>;
  /** Atomic OTP-style transition guard for messages (status in expected). */
  transitionMessage(id: string, expected: MessageStatus[], patch: Partial<MessageRow>): Promise<boolean>;
  countMessages(input: { projectId?: string; since?: Date; statuses?: MessageStatus[]; toPhone?: string }): Promise<number>;
  addAttempt(input: { messageId: string; gatewayId: string | null; outcome: AttemptOutcome; detail?: string }): Promise<void>;
  addDeliveryReport(input: { messageId: string; status: MessageStatus; detail?: string }): Promise<void>;
  addUsage(input: { projectId: string; messageId?: string | null; kind: string; units?: number; costCents?: number }): Promise<void>;
  countUsage(input: { projectId?: string; kind?: string; since?: Date }): Promise<number>;

  createOtp(c: Omit<OtpRow, "id" | "createdAt" | "attempts" | "consumedAt" | "verifiedAt"> & { id: string }): Promise<OtpRow>;
  getOtp(id: string): Promise<OtpRow | null>;
  pendingOtpFor(phone: string, purpose: string, projectId: string): Promise<OtpRow | null>;
  updateOtp(id: string, patch: Partial<OtpRow>): Promise<OtpRow | null>;
  /** Returns true exactly once for each successful status flip (atomic in Postgres). */
  flipOtpStatus(id: string, from: OtpRow["status"][], patch: Partial<OtpRow>): Promise<boolean>;
  incrementOtpAttempts(id: string): Promise<number>;
  addAudit(a: Omit<AuditRow, "id" | "createdAt">): Promise<void>;
  listAudit(limit?: number): Promise<AuditRow[]>;
  /** Day-scoped counter used for rate limits and daily caps (increments atomically in Postgres). */
  hitCounter(key: string, ttlSeconds: number): Promise<number>;
  pruneExpired(now: Date): Promise<{ messages: number; otps: number }>;
}

const now = () => new Date();
const id = () => randomUUID().replace(/-/g, "") + Date.now().toString(36);

export class MemoryStore implements ConnectStore {
  kind = "memory" as const;
  projects = new Map<string, ProjectRow>();
  apiKeys = new Map<string, ApiKeyRow>();
  gateways = new Map<string, GatewayRow>();
  messages = new Map<string, MessageRow>();
  otps = new Map<string, OtpRow>();
  heartbeats: HeartbeatRow[] = [];
  attempts: Array<{ messageId: string; gatewayId: string | null; outcome: AttemptOutcome; detail: string; createdAt: Date }> = [];
  reports: Array<{ messageId: string; status: MessageStatus; detail: string; createdAt: Date }> = [];
  usage: Array<{ projectId: string; messageId: string | null; kind: string; units: number; costCents: number; createdAt: Date }> = [];
  audits: AuditRow[] = [];
  counters = new Map<string, { count: number; expiresAt: number }>();

  async createProject(i: Parameters<ConnectStore["createProject"]>[0]) {
    const row: ProjectRow = { id: id(), organizationId: i.organizationId, name: i.name, slug: i.slug, env: i.env, smsEnabled: false, otpEnabled: true, dailyLimit: i.dailyLimit ?? 500, perPhoneDailyLimit: 12, suspendedAt: null, createdAt: now() };
    this.projects.set(row.id, row); return row;
  }
  async getProject(p: string) { return this.projects.get(p) ?? null; }
  async getProjectBySlug(s: string) { return [...this.projects.values()].find((p) => p.slug === s) ?? null; }
  async listProjects() { return [...this.projects.values()]; }
  async suspendProject(p: string) { const r = this.projects.get(p); if (r) r.suspendedAt = now(); }
  async setProjectSms(p: string, enabled: boolean) { const r = this.projects.get(p); if (r) r.smsEnabled = enabled; }

  async createApiKey(i: Parameters<ConnectStore["createApiKey"]>[0]) {
    const row: ApiKeyRow = { id: id(), projectId: i.projectId, prefix: i.prefix, secretHash: i.secretHash, label: i.label, scopes: i.scopes, status: "ACTIVE", expiresAt: i.expiresAt, lastUsedAt: null, ipAllowlist: i.ipAllowlist, createdAt: now(), revokedAt: null };
    this.apiKeys.set(row.id, row); return row;
  }
  async getApiKeyByHash(h: string) { return [...this.apiKeys.values()].find((k) => k.secretHash === h) ?? null; }
  async listApiKeys(projectId?: string) { return [...this.apiKeys.values()].filter((k) => !projectId || k.projectId === projectId); }
  async revokeApiKey(p: string) { const r = this.apiKeys.get(p); if (r) { r.status = "REVOKED"; r.revokedAt = now(); } }
  async touchApiKey(p: string) { const r = this.apiKeys.get(p); if (r) r.lastUsedAt = now(); }

  async createGateway(i: Parameters<ConnectStore["createGateway"]>[0]) {
    const row: GatewayRow = { id: id(), projectId: i.projectId, deviceName: i.deviceName, credentialHash: i.credentialHash, status: "PENDING", simLabel: "", networkName: "", subscriptionId: null, dailyLimit: i.dailyLimit ?? 200, sentToday: 0, sentTodayDate: "", paused: false, batteryLevel: null, appVersion: "", lastHeartbeatAt: null, pairedAt: null, revokedAt: null, createdAt: now() };
    this.gateways.set(row.id, row); return row;
  }
  async getGateway(g: string) { return this.gateways.get(g) ?? null; }
  async getGatewayByCredentialHash(h: string) { return [...this.gateways.values()].find((x) => x.credentialHash === h) ?? null; }
  async listGateways() { return [...this.gateways.values()]; }
  async updateGateway(g: string, patch: Partial<GatewayRow>) { const r = this.gateways.get(g); if (!r) return null; Object.assign(r, patch); return r; }
  async addHeartbeat(h: Omit<HeartbeatRow, "id" | "createdAt">) { this.heartbeats.push({ ...h, id: id(), createdAt: now() }); }
  async listHeartbeats(gatewayId: string, limit = 20) { return this.heartbeats.filter((h) => h.gatewayId === gatewayId).slice(-limit); }

  async createMessage(m: Omit<MessageRow, "id" | "createdAt" | "updatedAt">) {
    const row: MessageRow = { ...m, id: id(), createdAt: now(), updatedAt: now() };
    this.messages.set(row.id, row); return row;
  }
  async getMessage(m: string) { return this.messages.get(m) ?? null; }
  async getMessageByIdempotency(projectId: string, key: string) { return [...this.messages.values()].find((x) => x.projectId === projectId && x.idempotencyKey === key) ?? null; }
  async listMessages(opts?: { projectId?: string; status?: MessageStatus; limit?: number }) {
    let rows = [...this.messages.values()];
    if (opts?.projectId) rows = rows.filter((r) => r.projectId === opts.projectId);
    if (opts?.status) rows = rows.filter((r) => r.status === opts.status);
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return rows.slice(0, opts?.limit ?? 50);
  }
  async claimNextMessage(gatewayId: string, claimToken: string, claimSeconds: number, time: Date) {
    // Single-threaded claim here; the Prisma store uses FOR UPDATE SKIP LOCKED.
    const eligible = [...this.messages.values()]
      .filter((m) => (m.status === "QUEUED" || (m.status === "ASSIGNED" && m.claimExpiresAt !== null && m.claimExpiresAt <= time))
        && m.expiresAt > time && (!m.nextRetryAt || m.nextRetryAt <= time))
      .sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime());
    const m = eligible[0];
    if (!m) return null;
    m.status = "ASSIGNED"; m.gatewayId = gatewayId; m.claimToken = claimToken;
    m.claimedAt = time; m.claimExpiresAt = new Date(time.getTime() + claimSeconds * 1000); m.updatedAt = time;
    return m;
  }
  async updateMessage(m: string, patch: Partial<MessageRow>) { const r = this.messages.get(m); if (!r) return null; Object.assign(r, patch, { updatedAt: now() }); return r; }
  async transitionMessage(m: string, expected: MessageStatus[], patch: Partial<MessageRow>) {
    const r = this.messages.get(m); if (!r || !expected.includes(r.status)) return false;
    Object.assign(r, patch, { updatedAt: now() }); return true;
  }
  async countMessages(i: { projectId?: string; since?: Date; statuses?: MessageStatus[]; toPhone?: string }) {
    return [...this.messages.values()].filter((m) =>
      (!i.projectId || m.projectId === i.projectId) && (!i.since || m.createdAt >= i.since) &&
      (!i.statuses || i.statuses.includes(m.status)) && (!i.toPhone || m.toPhone === i.toPhone)).length;
  }
  async addAttempt(a: { messageId: string; gatewayId: string | null; outcome: AttemptOutcome; detail?: string }) { this.attempts.push({ ...a, detail: a.detail ?? "", createdAt: now() }); }
  async addDeliveryReport(r: { messageId: string; status: MessageStatus; detail?: string }) { this.reports.push({ ...r, detail: r.detail ?? "", createdAt: now() }); }
  async addUsage(u: { projectId: string; messageId?: string | null; kind: string; units?: number; costCents?: number }) {
    this.usage.push({ projectId: u.projectId, messageId: u.messageId ?? null, kind: u.kind, units: u.units ?? 1, costCents: u.costCents ?? 0, createdAt: now() });
  }
  async countUsage(i: { projectId?: string; kind?: string; since?: Date }) {
    return this.usage.filter((u) => (!i.projectId || u.projectId === i.projectId) && (!i.kind || u.kind === i.kind) && (!i.since || u.createdAt >= i.since)).reduce((s, u) => s + u.units, 0);
  }

  async createOtp(c: Parameters<ConnectStore["createOtp"]>[0]) {
    const row: OtpRow = { ...c, attempts: 0, consumedAt: null, verifiedAt: null, status: "PENDING", createdAt: now() };
    this.otps.set(row.id, row); return row;
  }
  async getOtp(o: string) { return this.otps.get(o) ?? null; }
  async pendingOtpFor(phone: string, purpose: string, projectId: string) {
    return [...this.otps.values()].filter((o) => o.phone === phone && o.purpose === purpose && o.projectId === projectId && o.status === "PENDING").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  }
  async updateOtp(o: string, patch: Partial<OtpRow>) { const r = this.otps.get(o); if (!r) return null; Object.assign(r, patch); return r; }
  async flipOtpStatus(o: string, from: OtpRow["status"][], patch: Partial<OtpRow>) {
    const r = this.otps.get(o); if (!r || !from.includes(r.status)) return false; Object.assign(r, patch); return true;
  }
  async incrementOtpAttempts(o: string) { const r = this.otps.get(o); if (!r) return 0; r.attempts += 1; return r.attempts; }
  async addAudit(a: Omit<AuditRow, "id" | "createdAt">) { this.audits.push({ ...a, id: id(), createdAt: now() }); }
  async listAudit(limit = 50) { return this.audits.slice(-limit).reverse(); }
  async hitCounter(key: string, ttlSeconds: number) {
    const t = Date.now();
    const cur = this.counters.get(key);
    if (!cur || cur.expiresAt <= t) { this.counters.set(key, { count: 1, expiresAt: t + ttlSeconds * 1000 }); return 1; }
    cur.count += 1; return cur.count;
  }
  async pruneExpired(time: Date) {
    let otps = 0;
    for (const o of this.otps.values()) if (o.status === "PENDING" && o.expiresAt <= time) { o.status = "EXPIRED"; otps += 1; }
    let messages = 0;
    for (const m of this.messages.values()) if ((m.status === "QUEUED" || m.status === "ASSIGNED") && m.expiresAt <= time) { m.status = "EXPIRED"; m.claimToken = null; messages += 1; }
    return { messages, otps };
  }
}
