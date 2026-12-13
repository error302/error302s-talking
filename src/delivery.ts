import { randomBytes } from "node:crypto";
import type { ConnectConfig } from "./config.js";
import { decryptPayload, encryptPayload, fingerprint, generateOtp, otpDigest, otpMatches } from "./crypto.js";
import { estimateSegments, isSupportedDestination, maskPhone, normalizePhone } from "./phone.js";
import { renderOtpTemplate } from "./templates.js";
import type { AttemptOutcome, ConnectStore, MessageRow, ProjectRow } from "./store.js";
import { attemptOutcomeFor } from "./store.js";
import { sha256Hex } from "./config.js";

export class ConnectError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const err = (s: number, c: string, m: string) => new ConnectError(s, c, m);

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const startOfDay = (d = new Date()) => new Date(`${dayKey(d)}T00:00:00.000Z`);

// Retry policy: UNKNOWN/SUBMITTED outcomes are NEVER auto-resent (duplicate risk).
// Only explicit FAILED-before-send outcomes retry, with exponential backoff.
const RETRY_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000];
const MAX_RETRIES = 4;

export interface OtpRequestResult { challengeId: string; expiresAt: Date; cooldownSeconds: number; messageId: string; reused: boolean }
export interface OtpVerifyResult { challengeId: string; phone: string; purpose: string; projectId: string }

type Actor = { type: string; id: string; projectId?: string | null };

export class DeliveryEngine {
  constructor(private cfg: ConnectConfig, private store: ConnectStore) {}

  private async audit(actor: Actor, action: string, entity = "", entityId = "", detail = "", projectId?: string | null) {
    await this.store.addAudit({ actorType: actor.type, actorId: actor.id, projectId: projectId ?? actor.projectId ?? null, action, entity, entityId, detail, ipHash: "" });
  }

  private assertProjectUsable(project: ProjectRow) {
    if (project.suspendedAt) throw err(403, "PROJECT_SUSPENDED", "This project is suspended.");
  }

  /** Queue an SMS. Idempotent per (project, idempotencyKey). Generic SMS needs smsEnabled. */
  async queueSms(input: {
    project: ProjectRow; to: string; body: string; fromLabel?: string;
    idempotencyKey: string; priority?: number; ttlSeconds?: number; kind: "otp" | "generic";
  }): Promise<MessageRow> {
    this.assertProjectUsable(input.project);
    if (input.kind === "generic" && !input.project.smsEnabled) {
      throw err(403, "SMS_NOT_APPROVED", "Generic SMS is not enabled for this project. OTP messaging is separate.");
    }
    if (input.kind === "generic" && input.project.env === "TEST" && !this.cfg.allowMock) {
      throw err(403, "SMS_NOT_APPROVED", "Test projects cannot queue live SMS.");
    }
    const phone = normalizePhone(input.to);
    if (!phone) throw err(400, "INVALID_PHONE", "Enter a valid mobile number in international format.");
    if (!isSupportedDestination(phone, this.cfg.supportedCountries)) {
      throw err(422, "DESTINATION_NOT_SUPPORTED", "SMS delivery to this country is not authorised yet.");
    }
    const key = (input.idempotencyKey || "").trim();
    if (!key || key.length > 128) throw err(400, "INVALID_IDEMPOTENCY_KEY", "An Idempotency-Key is required.");

    const existing = await this.store.getMessageByIdempotency(input.project.id, key);
    if (existing) return existing;

    // Daily caps: per project, per phone, global.
    const since = startOfDay();
    const [projectToday, phoneToday, globalToday] = await Promise.all([
      this.store.countMessages({ projectId: input.project.id, since }),
      this.store.countMessages({ projectId: input.project.id, since, toPhone: phone }),
      this.store.countMessages({ since }),
    ]);
    if (projectToday >= input.project.dailyLimit) throw err(429, "DAILY_LIMIT_REACHED", "Daily sending limit reached for this project.");
    if (phoneToday >= input.project.perPhoneDailyLimit) throw err(429, "DAILY_LIMIT_REACHED", "Daily sending limit reached for this number.");
    if (globalToday >= this.cfg.globalDailyLimit) throw err(429, "GLOBAL_LIMIT_REACHED", "Daily messaging budget reached. Try again tomorrow.");

    const segments = estimateSegments(input.body);
    const ttl = Math.min(Math.max(input.ttlSeconds ?? 600, 60), 3600);
    const row = await this.store.createMessage({
      projectId: input.project.id, gatewayId: null, idempotencyKey: key,
      toPhone: phone, fromLabel: input.fromLabel ?? "", bodyCiphertext: encryptPayload(this.cfg, input.body),
      bodyPreviewHash: fingerprint(this.cfg, "body", input.body), segments,
      priority: Math.min(9, Math.max(1, input.priority ?? 5)),
      status: "QUEUED", claimToken: null, claimedAt: null, claimExpiresAt: null,
      retryCount: 0, nextRetryAt: null, expiresAt: new Date(Date.now() + ttl * 1000),
      submittedAt: null, deliveredAt: null, failedAt: null, failureCode: "", failureDetail: "",
      costCents: segments * this.cfg.costPerSegmentCents,
    });
    await this.store.addUsage({ projectId: input.project.id, messageId: row.id, kind: input.kind === "otp" ? "otp_requested" : "sms_sent", units: segments, costCents: row.costCents });
    return row;
  }

  /** Request an OTP. Generic responses prevent account enumeration at the Mireli layer. */
  async requestOtp(input: {
    project: ProjectRow; phone: string; purpose?: string; appName?: string; locale?: string;
    appKey?: string; sessionRef?: string; ip?: string;
  }): Promise<OtpRequestResult> {
    this.assertProjectUsable(input.project);
    if (!input.project.otpEnabled) throw err(403, "OTP_NOT_ENABLED", "OTP is not enabled for this project.");
    const phone = normalizePhone(input.phone);
    if (!phone) throw err(400, "INVALID_PHONE", "Enter a valid mobile number.");
    if (!isSupportedDestination(phone, this.cfg.supportedCountries)) throw err(422, "DESTINATION_NOT_SUPPORTED", "Phone verification is not available for this number yet.");

    const purpose = input.purpose || "login";
    const allowed = ["login", "register", "link_phone", "recover", "sensitive_action", "2fa"];
    if (!allowed.includes(purpose)) throw err(400, "INVALID_PURPOSE", "Unknown verification purpose.");

    const destKey = fingerprint(this.cfg, "phone", phone);
    // Resend cooldown: minimum gap between codes for the same phone+purpose+project.
    const pending = await this.store.pendingOtpFor(phone, purpose, input.project.id);
    const cooldownMs = this.cfg.otpResendCooldownSeconds * 1000;
    if (pending && pending.status === "PENDING" && Date.now() - pending.createdAt.getTime() < cooldownMs && pending.expiresAt > new Date()) {
      throw err(429, "RESEND_COOLDOWN", `Please wait ${this.cfg.otpResendCooldownSeconds} seconds before requesting another code.`);
    }
    // Rate limits (counters): per phone per minute/day, per IP per minute, global caps.
    // The daily cap counts successful requests; cooldown hits return before counting.
    const day = dayKey();
    const checks: Array<[string, number, number]> = [
      [`otp:req:phone:${destKey}:${day}`, input.project.perPhoneDailyLimit, 86400],
      [`otp:req:phone-min:${destKey}:${Math.floor(Date.now() / 60000)}`, 3, 120],
    ];
    if (input.ip) checks.push([`otp:req:ip:${fingerprint(this.cfg, "ip", input.ip)}:${Math.floor(Date.now() / 60000)}`, 20, 120]);
    for (const [key, max, ttl] of checks) {
      const count = await this.store.hitCounter(key, ttl);
      if (count > max) throw err(429, "RATE_LIMITED", "Too many requests. Please wait a few minutes and try again.");
    }

    const challengeId = randomBytes(24).toString("hex");
    const code = generateOtp();
    const expiresAt = new Date(Date.now() + this.cfg.otpTtlSeconds * 1000);
    const appName = (input.appName || input.project.name || "error302").slice(0, 24);
    const body = renderOtpTemplate(input.locale || "en", purpose, appName, code);
    const message = await this.queueSms({
      project: input.project, to: phone, body, idempotencyKey: `otp:${challengeId}`,
      priority: 1, ttlSeconds: this.cfg.otpTtlSeconds, kind: "otp",
    });
    const challenge = await this.store.createOtp({
      id: challengeId, projectId: input.project.id, phone, purpose,
      appKey: input.appKey ?? "", sessionRef: input.sessionRef ?? "", destinationKey: destKey,
      codeHash: otpDigest(this.cfg, challengeId, code), messageId: message.id,
      status: "PENDING", maxAttempts: this.cfg.otpMaxAttempts, expiresAt,
    });
    await this.audit({ type: "api_key", id: input.project.id, projectId: input.project.id }, "otp.requested", "otp_challenge", challenge.id, `phone=${maskPhone(phone)} purpose=${purpose}`);
    return { challengeId: challenge.id, expiresAt, cooldownSeconds: this.cfg.otpResendCooldownSeconds, messageId: message.id, reused: false };
  }

  /** Verify an OTP once. The first correct code flips PENDING -> VERIFIED.
   *  Presenting any code again while VERIFIED fails; the caller must either
   *  consume it (account action done) or undoVerifyOtp (action not done)
   *  to return it to PENDING. After consume, every use fails.
   *  A wrong code counts one attempt. */
  async verifyOtp(input: { project: ProjectRow; challengeId: string; code: string; purpose?: string }): Promise<OtpVerifyResult> {
    const denied = () => new ConnectError(401, "INVALID_CHALLENGE", "The code is invalid or expired.");
    if (!/^[a-f0-9]{48}$/.test(input.challengeId) || !/^\d{6}$/.test(input.code)) throw denied();
    const challenge = await this.store.getOtp(input.challengeId);
    if (!challenge || challenge.projectId !== input.project.id) throw denied();
    if (challenge.status !== "PENDING") throw denied();
    if (challenge.expiresAt <= new Date()) {
      await this.store.flipOtpStatus(challenge.id, ["PENDING"], { status: "EXPIRED" });
      throw denied();
    }
    if (input.purpose && challenge.purpose !== input.purpose) throw denied();
    if (challenge.attempts >= challenge.maxAttempts) {
      await this.store.flipOtpStatus(challenge.id, ["PENDING"], { status: "LOCKED" });
      throw denied();
    }
    const attempts = await this.store.incrementOtpAttempts(challenge.id);
    if (!otpMatches(this.cfg, challenge.id, input.code, challenge.codeHash)) {
      if (attempts >= challenge.maxAttempts) await this.store.flipOtpStatus(challenge.id, ["PENDING"], { status: "LOCKED" });
      throw denied();
    }
    const flipped = await this.store.flipOtpStatus(challenge.id, ["PENDING"], { status: "VERIFIED", verifiedAt: new Date() });
    if (!flipped) throw denied();
    await this.store.addUsage({ projectId: input.project.id, messageId: challenge.messageId, kind: "otp_verified" });
    return { challengeId: challenge.id, phone: challenge.phone, purpose: challenge.purpose, projectId: challenge.projectId };
  }

  /** Undo a verify whose account action did not finish. Only VERIFIED -> PENDING,
   *  only while unexpired with attempts left. This replaces re-verify:
   *  the caller goes back to the start instead of presenting the code twice. */
  async undoVerifyOtp(input: { project: ProjectRow; challengeId: string }): Promise<void> {
    const challenge = await this.store.getOtp(input.challengeId);
    if (!challenge || challenge.projectId !== input.project.id) throw new ConnectError(401, "INVALID_CHALLENGE", "The code is invalid or expired.");
    if (challenge.expiresAt <= new Date() || challenge.attempts >= challenge.maxAttempts) {
      await this.store.flipOtpStatus(challenge.id, ["VERIFIED"], { status: "CANCELLED" });
      throw new ConnectError(401, "INVALID_CHALLENGE", "The code is invalid or expired.");
    }
    const flipped = await this.store.flipOtpStatus(challenge.id, ["VERIFIED"], { status: "PENDING", verifiedAt: null });
    if (!flipped) throw new ConnectError(401, "INVALID_CHALLENGE", "The code is invalid or expired.");
  }

  /** Account-action gate: only a VERIFIED challenge may be consumed, and only once. */
  async consumeOtp(input: { project: ProjectRow; challengeId: string }): Promise<void> {
    const flipped = await this.store.flipOtpStatus(input.challengeId, ["VERIFIED"], { status: "CONSUMED", consumedAt: new Date() });
    if (!flipped) throw new ConnectError(401, "INVALID_CHALLENGE", "This code has already been used.");
  }

  async cancelOtp(input: { project: ProjectRow; challengeId: string }): Promise<void> {
    const challenge = await this.store.getOtp(input.challengeId);
    if (!challenge || challenge.projectId !== input.project.id) return;
    await this.store.flipOtpStatus(challenge.id, ["PENDING", "VERIFIED"], { status: "CANCELLED" });
    if (challenge.messageId) {
      await this.store.transitionMessage(challenge.messageId, ["QUEUED", "ASSIGNED"], { status: "CANCELLED", claimToken: null });
    }
  }

  // ---- Gateway side ----

  async claimJobs(gatewayId: string, max = 5): Promise<MessageRow[]> {
    const gateway = await this.store.getGateway(gatewayId);
    if (!gateway || gateway.status !== "ACTIVE" || gateway.revokedAt) throw err(403, "GATEWAY_NOT_ACTIVE", "This gateway is not authorised to send.");
    if (gateway.paused) return [];
    const out: MessageRow[] = [];
    const today = dayKey();
    let sentToday = gateway.sentTodayDate === today ? gateway.sentToday : 0;
    for (let i = 0; i < Math.min(max, 10); i++) {
      if (sentToday >= gateway.dailyLimit) break;
      const token = randomBytes(18).toString("hex");
      const claimed = await this.store.claimNextMessage(gatewayId, token, 120, new Date());
      if (!claimed) break;
      await this.store.addAttempt({ messageId: claimed.id, gatewayId, outcome: "CLAIMED" });
      out.push(claimed);
      sentToday += 1;
    }
    if (out.length) await this.store.updateGateway(gatewayId, gateway.sentTodayDate === today ? { sentToday } : { sentToday, sentTodayDate: today });
    return out;
  }

  /** Plaintext body for a claimed job. Only the claiming gateway, only while ASSIGNED. */
  async jobBodyForGateway(messageId: string, gatewayId: string, claimToken: string): Promise<string> {
    const m = await this.store.getMessage(messageId);
    if (!m || m.gatewayId !== gatewayId || m.claimToken !== claimToken || m.status !== "ASSIGNED") {
      throw err(404, "JOB_NOT_FOUND", "Job not found for this gateway.");
    }
    return decryptPayload(this.cfg, m.bodyCiphertext);
  }

  /**
   * Gateway result reporting.
   *  - SUBMITTED: Android handed the SMS to the radio. NOT delivered.
   *  - DELIVERED: only from a real delivery report (sentIntent/deliveryIntent result).
   *  - FAILED: explicit failure before radio acceptance (no airtime, no SIM, radio error).
   *  - UNKNOWN: outcome uncertain — never auto-resent.
   */
  async reportJobResult(input: {
    gatewayId: string; messageId: string; claimToken: string;
    outcome: "SUBMITTED" | "DELIVERED" | "FAILED" | "UNKNOWN";
    detail?: string; providerRef?: string;
  }): Promise<MessageRow> {
    const m = await this.store.getMessage(input.messageId);
    if (!m || m.gatewayId !== input.gatewayId || m.claimToken !== input.claimToken) {
      throw err(404, "JOB_NOT_FOUND", "Job not found for this gateway.");
    }
    const nowDate = new Date();
    if (input.outcome === "FAILED") {
      const retryable = m.retryCount < MAX_RETRIES && m.status !== "DELIVERED";
      const fromStatuses: MessageRow["status"][] = ["ASSIGNED", "PROCESSING", "QUEUED"];
      const patch: Partial<MessageRow> = retryable
        ? { status: "QUEUED", claimToken: null, gatewayId: null, retryCount: m.retryCount + 1, nextRetryAt: new Date(nowDate.getTime() + (RETRY_BACKOFF_MS[Math.min(m.retryCount, RETRY_BACKOFF_MS.length - 1)] ?? 30_000)), failureCode: "GATEWAY_FAILED", failureDetail: (input.detail ?? "").slice(0, 300) }
        : { status: "FAILED", claimToken: null, failedAt: nowDate, failureCode: "GATEWAY_FAILED", failureDetail: (input.detail ?? "").slice(0, 300) };
      const ok = await this.store.transitionMessage(m.id, fromStatuses, patch);
      if (!ok) throw err(409, "JOB_ALREADY_FINAL", "This job has already been finalised.");
      await this.store.addAttempt({ messageId: m.id, gatewayId: input.gatewayId, outcome: "FAILED", detail: patch.failureDetail });
      await this.store.addDeliveryReport({ messageId: m.id, status: patch.status!, detail: patch.failureDetail });
      return (await this.store.getMessage(m.id))!;
    }
    const next: MessageRow["status"] = input.outcome;
    const patch: Partial<MessageRow> = {
      status: next,
      submittedAt: input.outcome === "SUBMITTED" || input.outcome === "DELIVERED" ? nowDate : m.submittedAt,
      deliveredAt: input.outcome === "DELIVERED" ? nowDate : m.deliveredAt,
      claimToken: input.outcome === "DELIVERED" ? null : m.claimToken,
      failureDetail: input.outcome === "UNKNOWN" ? (input.detail ?? "Outcome uncertain; not resent.").slice(0, 300) : m.failureDetail,
    };
    const ok = await this.store.transitionMessage(m.id, ["ASSIGNED", "PROCESSING", "SUBMITTED", "UNKNOWN"], patch);
    if (!ok) throw err(409, "JOB_ALREADY_FINAL", "This job has already been finalised.");
    await this.store.addAttempt({ messageId: m.id, gatewayId: input.gatewayId, outcome: attemptOutcomeFor(input.outcome), detail: input.detail ?? "" });
    await this.store.addDeliveryReport({ messageId: m.id, status: next, detail: input.detail ?? "" });
    if (input.outcome === "DELIVERED") await this.store.addUsage({ projectId: m.projectId, messageId: m.id, kind: "sms_delivered" });
    return (await this.store.getMessage(m.id))!;
  }

  async heartbeat(gatewayId: string, h: {
    batteryLevel?: number | null; networkName?: string; simLabel?: string;
    queuedLocal?: number; submitted?: number; delivered?: number; failed?: number;
    paused?: boolean; appVersion?: string; subscriptionId?: number | null;
  }): Promise<void> {
    const gateway = await this.store.getGateway(gatewayId);
    if (!gateway || gateway.revokedAt) throw err(403, "GATEWAY_NOT_ACTIVE", "This gateway is not authorised.");
    await this.store.addHeartbeat({
      gatewayId, batteryLevel: h.batteryLevel ?? null, networkName: h.networkName ?? "", simLabel: h.simLabel ?? "",
      queuedLocal: h.queuedLocal ?? 0, submitted: h.submitted ?? 0, delivered: h.delivered ?? 0, failed: h.failed ?? 0,
      paused: h.paused ?? gateway.paused, appVersion: h.appVersion ?? "",
    });
    await this.store.updateGateway(gatewayId, {
      status: gateway.status === "PENDING" ? "ACTIVE" : gateway.status,
      pairedAt: gateway.pairedAt ?? new Date(),
      lastHeartbeatAt: new Date(), batteryLevel: h.batteryLevel ?? gateway.batteryLevel,
      networkName: h.networkName ?? gateway.networkName, simLabel: h.simLabel ?? gateway.simLabel,
      subscriptionId: h.subscriptionId ?? gateway.subscriptionId, appVersion: h.appVersion ?? gateway.appVersion,
      paused: h.paused ?? gateway.paused,
    });
  }

  async hasLiveGateway(): Promise<boolean> {
    const gateways = await this.store.listGateways();
    const cutoff = Date.now() - 3 * 60_000;
    return gateways.some((g) => g.status === "ACTIVE" && !g.paused && !g.revokedAt && g.lastHeartbeatAt !== null && g.lastHeartbeatAt.getTime() > cutoff);
  }

  async prune(nowDate = new Date()): Promise<{ messages: number; otps: number }> {
    return this.store.pruneExpired(nowDate);
  }

  // ---- Keys / gateways (admin & provisioning) ----

  async mintApiKey(input: { projectId: string; env: "TEST" | "LIVE"; scopes: string[]; label?: string; expiresAt?: Date | null; ipAllowlist?: string[] }) {
    const prefix = input.env === "LIVE" ? "e302_live_" : "e302_test_";
    const secret = `${prefix}${randomBytes(24).toString("base64url")}`;
    const row = await this.store.createApiKey({
      projectId: input.projectId, prefix, secretHash: sha256Hex(secret),
      label: input.label ?? "", scopes: input.scopes, expiresAt: input.expiresAt ?? null, ipAllowlist: input.ipAllowlist ?? [],
    });
    return { key: row, secret }; // secret shown exactly once
  }

  async mintGatewayCredential(input: { projectId?: string | null; deviceName: string; dailyLimit?: number }) {
    const deviceSecret = `e302_gw_${randomBytes(24).toString("base64url")}`;
    const row = await this.store.createGateway({
      projectId: input.projectId ?? null, deviceName: input.deviceName,
      credentialHash: sha256Hex(deviceSecret), dailyLimit: input.dailyLimit,
    });
    return { gateway: row, deviceSecret }; // shown once at pairing
  }
}
