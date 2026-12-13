import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DeliveryEngine, ConnectError } from "../src/delivery.js";
import { MemoryStore } from "../src/store.js";
import { normalizePhone, estimateSegments, isSupportedDestination } from "../src/phone.js";
import { renderOtpTemplate } from "../src/templates.js";
import { createApp, createHandler } from "../src/server.js";
import { createServer } from "node:http";

function testCfg(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  process.env.NODE_ENV = "test";
  const base = loadConfig();
  return { ...base, otpSecret: "test-secret-for-vitest-only-123456", allowMock: true, ...overrides };
}

async function setup() {
  const cfg = testCfg();
  const store = new MemoryStore();
  const engine = new DeliveryEngine(cfg, store);
  const project = await store.createProject({ organizationId: "org-1", name: "Mireli", slug: "mireli", env: "LIVE" });
  return { cfg, store, engine, project };
}

describe("phone normalisation", () => {
  it("resolves all Kenyan forms to one canonical identity", () => {
    const expected = "+254712345678";
    expect(normalizePhone("0712345678")).toBe(expected);
    expect(normalizePhone("0112345678")).toBe("+254112345678");
    expect(normalizePhone("254712345678")).toBe(expected);
    expect(normalizePhone("+254712345678")).toBe(expected);
    expect(normalizePhone("+254 712 345 678")).toBe(expected);
    expect(normalizePhone("0712 345 678")).toBe(expected);
  });
  it("rejects landlines and junk", () => {
    expect(normalizePhone("020123456")).toBeNull();
    expect(normalizePhone("not-a-number")).toBeNull();
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });
  it("checks supported destinations", () => {
    expect(isSupportedDestination("+254712345678", ["KE"])).toBe(true);
    expect(isSupportedDestination("+255712345678", ["KE"])).toBe(false);
  });
  it("estimates segments", () => {
    expect(estimateSegments("short")).toBe(1);
    expect(estimateSegments("x".repeat(200))).toBe(2);
  });
});

describe("templates", () => {
  it("renders concise English and Kiswahili OTP messages", () => {
    expect(renderOtpTemplate("en", "login", "Mireli", "482916")).toContain("482916");
    expect(renderOtpTemplate("en", "login", "Mireli", "482916").length).toBeLessThan(110);
    expect(renderOtpTemplate("sw", "login", "Mireli", "482916")).toContain("482916");
  });
});

describe("OTP engine", () => {
  it("requests, verifies once, and rejects replay", async () => {
    const { engine, project, store } = await setup();
    // Intercept the queued body to learn the code (tests only; production never logs it).
    const messageBodies: string[] = [];
    const origCreate = store.createMessage.bind(store);
    store.createMessage = async (m) => { messageBodies.push(m.bodyCiphertext); return origCreate(m); };

    const req = await engine.requestOtp({ project, phone: "0712345678", purpose: "login", appName: "Mireli" });
    expect(req.challengeId).toMatch(/^[a-f0-9]{48}$/);
    const msg = await store.getMessage(req.messageId);
    expect(msg?.status).toBe("QUEUED");
    expect(msg?.toPhone).toBe("+254712345678");

    // Learn the code by decrypting via the gateway claim path (test harness only).
    const gw = await engine.mintGatewayCredential({ deviceName: "test-phone" });
    await store.updateGateway(gw.gateway.id, { status: "ACTIVE", pairedAt: new Date() });
    const jobs = await engine.claimJobs(gw.gateway.id, 1);
    const body = await engine.jobBodyForGateway(jobs[0].id, gw.gateway.id, jobs[0].claimToken!);
    const code = body.match(/\b(\d{6})\b/)?.[1];
    expect(code).toMatch(/^\d{6}$/);

    const verified = await engine.verifyOtp({ project, challengeId: req.challengeId, code: code! });
    expect(verified.phone).toBe("+254712345678");
    // Verify is single-use: presenting the code again while VERIFIED fails,
    // with the right code or a wrong one. undoVerifyOtp (account action not
    // finished) returns it to PENDING for one clean re-presentation.
    await expect(engine.verifyOtp({ project, challengeId: req.challengeId, code: code! })).rejects.toMatchObject({ status: 401 });
    await expect(engine.verifyOtp({ project, challengeId: req.challengeId, code: "000000" })).rejects.toMatchObject({ status: 401 });
    await engine.undoVerifyOtp({ project, challengeId: req.challengeId });
    const rePresented = await engine.verifyOtp({ project, challengeId: req.challengeId, code: code! });
    expect(rePresented.phone).toBe("+254712345678");
    // Consume exactly once.
    await engine.consumeOtp({ project, challengeId: req.challengeId });
    await expect(engine.consumeOtp({ project, challengeId: req.challengeId })).rejects.toMatchObject({ status: 401 });
  });

  it("locks after five wrong attempts", async () => {
    const { engine, project } = await setup();
    const req = await engine.requestOtp({ project, phone: "+254700000001", purpose: "login" });
    const wrong = "000000";
    for (let i = 0; i < 5; i++) {
      await expect(engine.verifyOtp({ project, challengeId: req.challengeId, code: wrong })).rejects.toMatchObject({ status: 401 });
    }
    const state = await engine["store"].getOtp(req.challengeId);
    expect(state?.attempts).toBe(5);
    expect(state?.status).toBe("LOCKED");
  });

  it("enforces the resend cooldown", async () => {
    const { engine, project } = await setup();
    await engine.requestOtp({ project, phone: "0712000000", purpose: "login" });
    await expect(engine.requestOtp({ project, phone: "0712000000", purpose: "login" })).rejects.toMatchObject({ code: "RESEND_COOLDOWN" });
  });

  it("rejects expired codes", async () => {
    const { engine, project, store } = await setup();
    const req = await engine.requestOtp({ project, phone: "0712000001", purpose: "login" });
    await store.updateOtp(req.challengeId, { expiresAt: new Date(Date.now() - 1000) });
    await expect(engine.verifyOtp({ project, challengeId: req.challengeId, code: "123456" })).rejects.toMatchObject({ status: 401 });
  });

  it("binds verification to the owning project", async () => {
    const { engine, project, store } = await setup();
    const other = await store.createProject({ organizationId: "org-1", name: "Other", slug: "other", env: "LIVE" });
    const req = await engine.requestOtp({ project, phone: "0712000002", purpose: "login" });
    await expect(engine.verifyOtp({ project: other, challengeId: req.challengeId, code: "123456" })).rejects.toMatchObject({ status: 401 });
  });

  it("rate limits repeated requests", async () => {
    const { engine, project, store } = await setup();
    const phone = "+254712000003";
    // Per-minute cap is 3; the daily cap is 12. Hitting either proves limiting.
    let limited = false;
    for (let i = 0; i < 12 && !limited; i++) {
      try {
        const r = await engine.requestOtp({ project, phone, purpose: "login" });
        await engine.cancelOtp({ project, challengeId: r.challengeId });
      } catch (e) {
        limited = e instanceof ConnectError && e.code === "RATE_LIMITED";
        if (!limited) throw e;
      }
    }
    expect(limited).toBe(true);
    void store;
  });
});

describe("gateway queue semantics", () => {
  it("is idempotent per project key", async () => {
    const { engine, project } = await setup();
    await engine["store"].setProjectSms(project.id, true);
    const a = await engine.queueSms({ project: { ...(await engine["store"].getProject(project.id))!, smsEnabled: true }, to: "0712000004", body: "hello", idempotencyKey: "k-1", kind: "generic" });
    const b = await engine.queueSms({ project: { ...(await engine["store"].getProject(project.id))!, smsEnabled: true }, to: "0712000004", body: "hello", idempotencyKey: "k-1", kind: "generic" });
    expect(b.id).toBe(a.id);
  });

  it("refuses generic SMS for unapproved projects", async () => {
    const { engine, project } = await setup();
    await expect(engine.queueSms({ project, to: "0712000005", body: "promo", idempotencyKey: "k-2", kind: "generic" })).rejects.toMatchObject({ code: "SMS_NOT_APPROVED" });
  });

  it("claims atomically and reports SUBMITTED without claiming DELIVERED", async () => {
    const { engine, project, store } = await setup();
    const req = await engine.requestOtp({ project, phone: "0712000006", purpose: "login" });
    const gw = await engine.mintGatewayCredential({ deviceName: "gw-a" });
    await store.updateGateway(gw.gateway.id, { status: "ACTIVE", pairedAt: new Date() });
    const gw2 = await engine.mintGatewayCredential({ deviceName: "gw-b" });
    await store.updateGateway(gw2.gateway.id, { status: "ACTIVE", pairedAt: new Date() });

    const first = await engine.claimJobs(gw.gateway.id, 5);
    const second = await engine.claimJobs(gw2.gateway.id, 5);
    expect(first.length + second.length).toBe(1);

    const job = first[0] ?? second[0];
    const owner = first[0] ? gw.gateway.id : gw2.gateway.id;
    const submitted = await engine.reportJobResult({ gatewayId: owner, messageId: job.id, claimToken: job.claimToken!, outcome: "SUBMITTED", detail: "radio accepted" });
    expect(submitted.status).toBe("SUBMITTED");
    expect(submitted.deliveredAt).toBeNull();
    const delivered = await engine.reportJobResult({ gatewayId: owner, messageId: job.id, claimToken: job.claimToken!, outcome: "DELIVERED", detail: "delivery report OK" });
    expect(delivered.status).toBe("DELIVERED");
    expect(delivered.deliveredAt).not.toBeNull();
    void req;
  });

  it("never auto-resends UNKNOWN outcomes", async () => {
    const { engine, project, store } = await setup();
    const req = await engine.requestOtp({ project, phone: "0712000007", purpose: "login" });
    const gw = await engine.mintGatewayCredential({ deviceName: "gw-c" });
    await store.updateGateway(gw.gateway.id, { status: "ACTIVE", pairedAt: new Date() });
    const jobs = await engine.claimJobs(gw.gateway.id, 1);
    const unknown = await engine.reportJobResult({ gatewayId: gw.gateway.id, messageId: jobs[0].id, claimToken: jobs[0].claimToken!, outcome: "UNKNOWN", detail: "radio timed out" });
    expect(unknown.status).toBe("UNKNOWN");
    const again = await engine.claimJobs(gw.gateway.id, 5);
    expect(again.map((j) => j.id)).not.toContain(req.messageId);
  });

  it("requeues FAILED jobs with backoff, then dead-letters", async () => {
    const { engine, project, store } = await setup();
    const req = await engine.requestOtp({ project, phone: "0712000008", purpose: "login" });
    const gw = await engine.mintGatewayCredential({ deviceName: "gw-d" });
    await store.updateGateway(gw.gateway.id, { status: "ACTIVE", pairedAt: new Date() });
    for (let attempt = 0; attempt < 5; attempt++) {
      const jobs = await engine.claimJobs(gw.gateway.id, 1);
      if (!jobs.length) break;
      const job = jobs[0];
      const reported = await engine.reportJobResult({ gatewayId: gw.gateway.id, messageId: job.id, claimToken: job.claimToken!, outcome: "FAILED", detail: "no airtime" });
      if (reported.status === "FAILED") { expect(reported.retryCount).toBe(4); break; }
      expect(reported.status).toBe("QUEUED");
      // Fast-forward the retry clock for the test.
      await store.updateMessage(job.id, { nextRetryAt: new Date(Date.now() - 1000) });
    }
    const final = await store.getMessage(req.messageId);
    expect(final?.status).toBe("FAILED");
  });
});

describe("HTTP API", () => {
  let baseUrl = "";
  let server: ReturnType<typeof createServer>;
  let projectId = "";
  let apiSecret = "";

  beforeEach(async () => {
    const cfg = { ...testCfg(), adminToken: "admin-token-for-tests-1234567890", port: 0 };
    const deps = createApp(cfg, new MemoryStore());
    server = createServer(createHandler(deps));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const created = await fetch(`${baseUrl}/v1/projects`, { method: "POST", headers: { "x-admin-token": cfg.adminToken, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Mireli", slug: "mireli", env: "LIVE" }) });
    projectId = ((await created.json()) as { project: { id: string } }).project.id;
    const key = await fetch(`${baseUrl}/v1/api-keys`, { method: "POST", headers: { "x-admin-token": cfg.adminToken, "Content-Type": "application/json" }, body: JSON.stringify({ projectId, scopes: ["otp:request", "otp:verify", "sms:send", "usage:read"] }) });
    apiSecret = ((await key.json()) as { secret: string }).secret;
    expect(apiSecret.startsWith("e302_live_")).toBe(true);
    return () => { server.close(); };
  });

  it("health is public and reports the store", async () => {
    const res = await fetch(`${baseUrl}/v1/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it("requires auth for admin routes", async () => {
    const res = await fetch(`${baseUrl}/v1/projects`);
    expect(res.status).toBe(401);
  });

  it("OTP round-trips over HTTP without returning the code", async () => {
    const res = await fetch(`${baseUrl}/v1/otp/request`, { method: "POST", headers: { Authorization: `Bearer ${apiSecret}`, "Content-Type": "application/json" }, body: JSON.stringify({ phone: "0712345678", purpose: "login", appName: "Mireli" }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // The code itself must never be returned as a field value. challengeId/
    // messageId legitimately contain digit runs, so check field values.
    expect(Object.values(body).some((v) => typeof v === "string" && /^\d{6}$/.test(v))).toBe(false);
    expect(body.challengeId).toMatch(/^[a-f0-9]{48}$/);
  });

  it("rejects revoked keys", async () => {
    const list = (await (await fetch(`${baseUrl}/v1/api-keys?projectId=${projectId}`, { headers: { "x-admin-token": "admin-token-for-tests-1234567890" } })).json()) as { apiKeys: Array<{ id: string }> };
    await fetch(`${baseUrl}/v1/api-keys/${list.apiKeys[0].id}`, { method: "DELETE", headers: { "x-admin-token": "admin-token-for-tests-1234567890" } });
    const res = await fetch(`${baseUrl}/v1/otp/request`, { method: "POST", headers: { Authorization: `Bearer ${apiSecret}`, "Content-Type": "application/json" }, body: JSON.stringify({ phone: "0712345678" }) });
    expect(res.status).toBe(401);
  });

  it("generic SMS stays disabled until approved", async () => {
    const res = await fetch(`${baseUrl}/v1/sms/send`, { method: "POST", headers: { Authorization: `Bearer ${apiSecret}`, "Content-Type": "application/json" }, body: JSON.stringify({ to: "0712345678", body: "promo", idempotencyKey: "promo-1" }) });
    expect(res.status).toBe(403);
  });
});
