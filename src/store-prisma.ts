import { Prisma, PrismaClient } from "@prisma/client";
import { randomBytes } from "node:crypto";
import type {
  ApiKeyRow, AttemptOutcome, ConnectStore, GatewayRow, HeartbeatRow, MessageRow, MessageStatus,
  OtpRow, ProjectRow,
} from "./store.js";

/**
 * PostgreSQL-backed store. Used when DATABASE_URL is set.
 * Claim uses a transaction with a row lock so two gateways can never take the same job.
 * OTP consumption flips status with a guarded update (atomic, single-winner).
 */
export class PrismaStore implements ConnectStore {
  kind = "prisma" as const;
  private db: PrismaClient;
  constructor(url?: string) {
    this.db = new PrismaClient(url ? { datasources: { db: { url } } } : undefined);
  }

  async createProject(i: Parameters<ConnectStore["createProject"]>[0]) {
    const org = await this.db.organization.upsert({ where: { id: i.organizationId }, update: {}, create: { id: i.organizationId, name: "error302 Labs" } }).catch(() => null);
    void org;
    // Slug is unique. Append a random suffix on collision instead of failing.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const slug = attempt === 0 ? i.slug : `${i.slug}-${randomBytes(4).toString("hex")}`;
      try {
        return (await this.db.project.create({ data: { organizationId: i.organizationId, name: i.name, slug, env: i.env, dailyLimit: i.dailyLimit ?? 500 } })) as unknown as ProjectRow;
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
      }
    }
    throw new Error("Could not allocate a unique project slug.");
  }
  async getProject(id: string) { return this.db.project.findUnique({ where: { id } }) as Promise<ProjectRow | null>; }
  async getProjectBySlug(slug: string) { return this.db.project.findUnique({ where: { slug } }) as Promise<ProjectRow | null>; }
  async listProjects() { return this.db.project.findMany({ orderBy: { createdAt: "desc" } }) as Promise<ProjectRow[]>; }
  async suspendProject(id: string) { await this.db.project.update({ where: { id }, data: { suspendedAt: new Date() } }); }
  async setProjectSms(id: string, enabled: boolean) { await this.db.project.update({ where: { id }, data: { smsEnabled: enabled } }); }

  async createApiKey(i: Parameters<ConnectStore["createApiKey"]>[0]) {
    return this.db.apiKey.create({ data: { projectId: i.projectId, prefix: i.prefix, secretHash: i.secretHash, label: i.label, scopes: i.scopes, expiresAt: i.expiresAt, ipAllowlist: i.ipAllowlist } }) as Promise<ApiKeyRow>;
  }
  async getApiKeyByHash(h: string) { return this.db.apiKey.findUnique({ where: { secretHash: h } }) as Promise<ApiKeyRow | null>; }
  async listApiKeys(projectId?: string) { return this.db.apiKey.findMany({ where: projectId ? { projectId } : undefined, orderBy: { createdAt: "desc" } }) as Promise<ApiKeyRow[]>; }
  async revokeApiKey(id: string) { await this.db.apiKey.update({ where: { id }, data: { status: "REVOKED", revokedAt: new Date() } }); }
  async touchApiKey(id: string) { await this.db.apiKey.update({ where: { id }, data: { lastUsedAt: new Date() } }).catch(() => undefined); }

  async createGateway(i: Parameters<ConnectStore["createGateway"]>[0]) {
    return this.db.gateway.create({ data: { projectId: i.projectId, deviceName: i.deviceName, credentialHash: i.credentialHash, dailyLimit: i.dailyLimit } }) as Promise<GatewayRow>;
  }
  async getGateway(id: string) { return this.db.gateway.findUnique({ where: { id } }) as Promise<GatewayRow | null>; }
  async getGatewayByCredentialHash(h: string) { return this.db.gateway.findUnique({ where: { credentialHash: h } }) as Promise<GatewayRow | null>; }
  async listGateways() { return this.db.gateway.findMany({ orderBy: { createdAt: "desc" } }) as Promise<GatewayRow[]>; }
  async updateGateway(id: string, patch: Partial<GatewayRow>) { return this.db.gateway.update({ where: { id }, data: patch as never }) as Promise<GatewayRow>; }
  async addHeartbeat(h: Omit<HeartbeatRow, "id" | "createdAt">) {
    await this.db.gatewayHeartbeat.create({ data: { gatewayId: h.gatewayId, batteryLevel: h.batteryLevel, networkName: h.networkName, simLabel: h.simLabel, queuedLocal: h.queuedLocal, submitted: h.submitted, delivered: h.delivered, failed: h.failed, paused: h.paused, appVersion: h.appVersion } });
  }
  async listHeartbeats(gatewayId: string, limit = 20) { return this.db.gatewayHeartbeat.findMany({ where: { gatewayId }, orderBy: { createdAt: "desc" }, take: limit }) as Promise<HeartbeatRow[]>; }

  async createMessage(m: Omit<MessageRow, "id" | "createdAt" | "updatedAt">) {
    return this.db.smsMessage.create({ data: m as never }) as Promise<MessageRow>;
  }
  async getMessage(id: string) { return this.db.smsMessage.findUnique({ where: { id } }) as Promise<MessageRow | null>; }
  async getMessageByIdempotency(projectId: string, key: string) {
    return this.db.smsMessage.findUnique({ where: { projectId_idempotencyKey: { projectId, idempotencyKey: key } } }) as Promise<MessageRow | null>;
  }
  async listMessages(opts?: { projectId?: string; status?: MessageStatus; limit?: number }) {
    return this.db.smsMessage.findMany({ where: { projectId: opts?.projectId, status: opts?.status }, orderBy: { createdAt: "desc" }, take: opts?.limit ?? 50 }) as Promise<MessageRow[]>;
  }
  async claimNextMessage(gatewayId: string, claimToken: string, claimSeconds: number, now: Date) {
    // One transaction: select, lock, and update together. The old code
    // selected and updated apart, so two gateways could claim one job.
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "SmsMessage"
        WHERE (status = 'QUEUED' OR (status = 'ASSIGNED' AND "claimExpiresAt" <= ${now}))
          AND "expiresAt" > ${now}
          AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= ${now})
        ORDER BY priority ASC, "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1`;
      const picked = rows[0];
      if (!picked) return null;
      const updated = await tx.smsMessage.update({
        where: { id: picked.id },
        data: { status: "ASSIGNED", gatewayId, claimToken, claimedAt: now, claimExpiresAt: new Date(now.getTime() + claimSeconds * 1000) },
      });
      return updated as unknown as MessageRow;
    });
  }
  async updateMessage(id: string, patch: Partial<MessageRow>) { return this.db.smsMessage.update({ where: { id }, data: patch as never }) as Promise<MessageRow>; }
  async transitionMessage(id: string, expected: MessageStatus[], patch: Partial<MessageRow>) {
    const res = await this.db.smsMessage.updateMany({ where: { id, status: { in: expected } }, data: patch as never });
    return res.count === 1;
  }
  async countMessages(i: { projectId?: string; since?: Date; statuses?: MessageStatus[]; toPhone?: string }) {
    return this.db.smsMessage.count({ where: { projectId: i.projectId, createdAt: i.since ? { gte: i.since } : undefined, status: i.statuses ? { in: i.statuses } : undefined, toPhone: i.toPhone } });
  }
  async addAttempt(a: { messageId: string; gatewayId: string | null; outcome: AttemptOutcome; detail?: string }) {
    await this.db.smsAttempt.create({ data: { messageId: a.messageId, gatewayId: a.gatewayId, outcome: a.outcome, detail: a.detail ?? "" } });
  }
  async addDeliveryReport(r: { messageId: string; status: MessageStatus; detail?: string }) {
    await this.db.deliveryReport.create({ data: { messageId: r.messageId, status: r.status, detail: r.detail ?? "" } });
  }
  async addUsage(u: { projectId: string; messageId?: string | null; kind: string; units?: number; costCents?: number }) {
    await this.db.usageRecord.create({ data: { projectId: u.projectId, messageId: u.messageId ?? null, kind: u.kind, units: u.units ?? 1, costCents: u.costCents ?? 0 } });
  }
  async countUsage(i: { projectId?: string; kind?: string; since?: Date }) {
    const agg = await this.db.usageRecord.aggregate({ where: { projectId: i.projectId, kind: i.kind, createdAt: i.since ? { gte: i.since } : undefined }, _sum: { units: true } });
    return agg._sum.units ?? 0;
  }

  async createOtp(c: Parameters<ConnectStore["createOtp"]>[0]) {
    const { id, ...rest } = c;
    return this.db.otpChallenge.create({ data: { id, ...rest } }) as Promise<OtpRow>;
  }
  async getOtp(id: string) { return this.db.otpChallenge.findUnique({ where: { id } }) as Promise<OtpRow | null>; }
  async pendingOtpFor(phone: string, purpose: string, projectId: string) {
    return this.db.otpChallenge.findFirst({ where: { phone, purpose, projectId, status: "PENDING" }, orderBy: { createdAt: "desc" } }) as Promise<OtpRow | null>;
  }
  async updateOtp(id: string, patch: Partial<OtpRow>) { return this.db.otpChallenge.update({ where: { id }, data: patch as never }) as Promise<OtpRow>; }
  async flipOtpStatus(id: string, from: OtpRow["status"][], patch: Partial<OtpRow>) {
    const res = await this.db.otpChallenge.updateMany({ where: { id, status: { in: from } }, data: patch as never });
    return res.count === 1;
  }
  async incrementOtpAttempts(id: string) {
    const updated = await this.db.otpChallenge.update({ where: { id }, data: { attempts: { increment: 1 } }, select: { attempts: true } });
    return updated.attempts;
  }
  async addAudit(a: Parameters<ConnectStore["addAudit"]>[0]) {
    await this.db.auditLog.create({ data: a });
  }
  async listAudit(limit = 50) { return this.db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: limit }) as Promise<Awaited<ReturnType<ConnectStore["listAudit"]>>>; }
  async hitCounter(key: string, ttlSeconds: number) {
    // Counter lives in RateLimitEvent rows: count events inside the window bucket.
    const bucketStart = new Date(Date.now() - ttlSeconds * 1000);
    await this.db.rateLimitEvent.create({ data: { scope: "counter", keyHash: key, action: "hit" } });
    return this.db.rateLimitEvent.count({ where: { scope: "counter", keyHash: key, createdAt: { gte: bucketStart } } });
  }
  async pruneExpired(now: Date) {
    const [otps, messages] = await Promise.all([
      this.db.otpChallenge.updateMany({ where: { status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED" } }),
      this.db.smsMessage.updateMany({ where: { status: { in: ["QUEUED", "ASSIGNED"] }, expiresAt: { lte: now } }, data: { status: "EXPIRED", claimToken: null } }),
    ]);
    return { messages: messages.count, otps: otps.count };
  }
}
