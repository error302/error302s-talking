import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ConnectConfig } from "./config.js";
import { loadConfig } from "./config.js";
import { DeliveryEngine, ConnectError } from "./delivery.js";
import { authenticateApiKey, authenticateGateway, bearerToken, clientIp, ipHash, isAdminRequest, requireScope } from "./auth.js";
import { maskPhone } from "./phone.js";
import { MemoryStore, type ConnectStore } from "./store.js";
import { PrismaStore } from "./store-prisma.js";

export interface AppDeps {
  cfg: ConnectConfig;
  store: ConnectStore;
  engine: DeliveryEngine;
}

export function createApp(cfg: ConnectConfig = loadConfig(), store?: ConnectStore): AppDeps {
  const resolvedStore: ConnectStore = store ?? (cfg.databaseUrl ? new PrismaStore(cfg.databaseUrl) : new MemoryStore());
  const engine = new DeliveryEngine(cfg, resolvedStore);
  return { cfg, store: resolvedStore, engine };
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(payload) });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try { return JSON.parse(text) as Record<string, unknown>; } catch { throw new ConnectError(400, "INVALID_JSON", "Request body must be valid JSON."); }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const bool = (v: unknown) => v === true;

function publicMessage(m: Awaited<ReturnType<ConnectStore["getMessage"]>>) {
  if (!m) return null;
  return {
    id: m.id, projectId: m.projectId, to: maskPhone(m.toPhone), toFull: m.toPhone,
    status: m.status, segments: m.segments, priority: m.priority,
    retryCount: m.retryCount, failureCode: m.failureCode,
    createdAt: m.createdAt, submittedAt: m.submittedAt, deliveredAt: m.deliveredAt,
    expiresAt: m.expiresAt, costCents: m.costCents,
  };
}

export function createHandler(deps: AppDeps) {
  const { cfg, store, engine } = deps;

  return async function handler(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/$/, "") || "/";
      const method = req.method ?? "GET";
      const requestLike = req as unknown as Request;

      if (method === "GET" && path === "/v1/health") {
        const live = await engine.hasLiveGateway().catch(() => false);
        return json(res, 200, {
          ok: true, service: "error302-connect", version: "0.1.0",
          store: store.kind, production: cfg.isProduction, mockAllowed: cfg.allowMock,
          gatewayLive: live, supportedCountries: cfg.supportedCountries,
          time: new Date().toISOString(),
        });
      }

      // ---------- Admin (token-protected) ----------
      const isAdminPath =
        path.startsWith("/v1/admin") || path.startsWith("/v1/projects") ||
        path.startsWith("/v1/api-keys") || path === "/v1/gateways/pair" ||
        path === "/v1/gateways";
      const isUsagePath = path.startsWith("/v1/usage") || path.startsWith("/v1/balance");
      if (isAdminPath || isUsagePath) {
        if (isAdminRequest(cfg, requestLike)) {
          return await handleAdmin(method, path, req, res, deps);
        }
        if (isUsagePath) {
          const apiAuth = await authenticateApiKey(cfg, store, requestLike);
          if (!apiAuth) return json(res, 401, { error: "Authentication required.", code: "UNAUTHENTICATED" });
          return await handleUsageBalance(apiAuth.project.id, path, res, deps);
        }
        return json(res, 401, { error: "Admin authentication required.", code: "ADMIN_REQUIRED" });
      }

      // ---------- OTP ----------
      if (method === "POST" && path === "/v1/otp/request") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "otp:request")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        const result = await engine.requestOtp({
          project: auth.project, phone: str(body.phone), purpose: str(body.purpose) || "login",
          appName: str(body.appName), locale: str(body.locale) || "en",
          appKey: str(body.appKey), sessionRef: str(body.sessionRef), ip: clientIp(requestLike),
        });
        return json(res, 200, { ok: true, challengeId: result.challengeId, expiresAt: result.expiresAt, cooldownSeconds: result.cooldownSeconds, messageId: result.messageId });
      }
      if (method === "POST" && path === "/v1/otp/verify") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "otp:verify")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        const verified = await engine.verifyOtp({ project: auth.project, challengeId: str(body.challengeId), code: str(body.code), purpose: str(body.purpose) || undefined });
        return json(res, 200, { ok: true, verified: true, challengeId: verified.challengeId, phone: verified.phone, purpose: verified.purpose });
      }
      if (method === "POST" && path === "/v1/otp/undo-verify") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "otp:verify")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        await engine.undoVerifyOtp({ project: auth.project, challengeId: str(body.challengeId) });
        return json(res, 200, { ok: true, undone: true });
      }
      if (method === "POST" && path === "/v1/otp/resend") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "otp:request")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        const result = await engine.requestOtp({
          project: auth.project, phone: str(body.phone), purpose: str(body.purpose) || "login",
          appName: str(body.appName), locale: str(body.locale) || "en", appKey: str(body.appKey), sessionRef: str(body.sessionRef), ip: clientIp(requestLike),
        });
        return json(res, 200, { ok: true, challengeId: result.challengeId, expiresAt: result.expiresAt, cooldownSeconds: result.cooldownSeconds, messageId: result.messageId });
      }
      if (method === "POST" && path === "/v1/otp/cancel") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "otp:request")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        await engine.cancelOtp({ project: auth.project, challengeId: str(body.challengeId) });
        return json(res, 200, { ok: true });
      }
      if (method === "POST" && path === "/v1/otp/consume") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "otp:verify")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        await engine.consumeOtp({ project: auth.project, challengeId: str(body.challengeId) });
        return json(res, 200, { ok: true, consumed: true });
      }

      // ---------- SMS ----------
      if (method === "POST" && path === "/v1/sms/send") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth || !requireScope(auth, "sms:send")) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const body = await readJson(req);
        const idem = str(body.idempotencyKey) || req.headers["idempotency-key"]?.toString() || "";
        const message = await engine.queueSms({
          project: auth.project, to: str(body.to), body: str(body.body),
          fromLabel: str(body.from), idempotencyKey: idem,
          priority: typeof body.priority === "number" ? body.priority : undefined,
          ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined,
          kind: "generic",
        });
        return json(res, 200, { ok: true, message: publicMessage(message) });
      }
      if (method === "GET" && path === "/v1/sms/messages") {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const rows = await store.listMessages({ projectId: auth.project.id, limit: 50 });
        return json(res, 200, { ok: true, messages: rows.map(publicMessage) });
      }
      const msgMatch = path.match(/^\/v1\/sms\/messages\/([^/]+)(\/status)?$/);
      if (method === "GET" && msgMatch) {
        const auth = await authenticateApiKey(cfg, store, requestLike);
        if (!auth) return json(res, 401, { error: "Invalid API key.", code: "UNAUTHENTICATED" });
        const m = await store.getMessage(msgMatch[1]);
        if (!m || m.projectId !== auth.project.id) return json(res, 404, { error: "Message not found.", code: "NOT_FOUND" });
        if (msgMatch[2] === "/status") return json(res, 200, { ok: true, id: m.id, status: m.status, deliveredAt: m.deliveredAt, submittedAt: m.submittedAt });
        return json(res, 200, { ok: true, message: publicMessage(m) });
      }

      // ---------- Gateway device ----------
      if (path.startsWith("/v1/gateways/") && path !== "/v1/gateways/pair") {
        const gw = await authenticateGateway(store, requestLike);
        if (!gw) return json(res, 401, { error: "Invalid gateway credential.", code: "UNAUTHENTICATED" });
        const gatewayId = gw.gateway.id;

        if (method === "POST" && path === "/v1/gateways/heartbeat") {
          const body = await readJson(req);
          await engine.heartbeat(gatewayId, {
            batteryLevel: typeof body.batteryLevel === "number" ? body.batteryLevel : null,
            networkName: str(body.networkName), simLabel: str(body.simLabel),
            queuedLocal: typeof body.queuedLocal === "number" ? body.queuedLocal : 0,
            submitted: typeof body.submitted === "number" ? body.submitted : 0,
            delivered: typeof body.delivered === "number" ? body.delivered : 0,
            failed: typeof body.failed === "number" ? body.failed : 0,
            paused: typeof body.paused === "boolean" ? body.paused : undefined,
            appVersion: str(body.appVersion),
            subscriptionId: typeof body.subscriptionId === "number" ? body.subscriptionId : null,
          });
          const fresh = await store.getGateway(gatewayId);
          return json(res, 200, { ok: true, paused: fresh?.paused ?? false, dailyLimit: fresh?.dailyLimit ?? 0, sentToday: fresh?.sentToday ?? 0 });
        }
        if (method === "POST" && path === "/v1/gateways/jobs/claim") {
          const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
          const max = typeof body.max === "number" ? Math.min(body.max, 10) : 5;
          const jobs = await engine.claimJobs(gatewayId, max);
          const out = [];
          for (const job of jobs) {
            const bodyText = await engine.jobBodyForGateway(job.id, gatewayId, job.claimToken!);
            out.push({ id: job.id, to: job.toPhone, body: bodyText, claimToken: job.claimToken, segments: job.segments, expiresAt: job.expiresAt });
          }
          return json(res, 200, { ok: true, jobs: out });
        }
        const jobStatus = path.match(/^\/v1\/gateways\/jobs\/([^/]+)\/status$/);
        if (method === "POST" && jobStatus) {
          const body = await readJson(req);
          const outcome = str(body.outcome).toUpperCase();
          if (!["SUBMITTED", "DELIVERED", "FAILED", "UNKNOWN"].includes(outcome)) {
            return json(res, 400, { error: "Outcome must be SUBMITTED, DELIVERED, FAILED or UNKNOWN.", code: "INVALID_OUTCOME" });
          }
          const updated = await engine.reportJobResult({
            gatewayId, messageId: jobStatus[1], claimToken: str(body.claimToken),
            outcome: outcome as "SUBMITTED" | "DELIVERED" | "FAILED" | "UNKNOWN",
            detail: str(body.detail), providerRef: str(body.providerRef),
          });
          return json(res, 200, { ok: true, message: publicMessage(updated) });
        }
        if (method === "GET" && path === "/v1/gateways/configuration") {
          const fresh = await store.getGateway(gatewayId);
          return json(res, 200, {
            ok: true,
            gateway: fresh ? { id: fresh.id, deviceName: fresh.deviceName, status: fresh.status, paused: fresh.paused, dailyLimit: fresh.dailyLimit, sentToday: fresh.sentToday, simLabel: fresh.simLabel, networkName: fresh.networkName, subscriptionId: fresh.subscriptionId } : null,
            pollIntervalSeconds: 20, heartbeatIntervalSeconds: 60,
          });
        }
      }

      return json(res, 404, { error: "Not found.", code: "NOT_FOUND" });
    } catch (error) {
      if (error instanceof ConnectError) return json(res, error.status, { error: error.message, code: error.code });
      console.error("connect request failed", error);
      return json(res, 500, { error: "Internal server error.", code: "INTERNAL" });
    }
  };
}

async function handleUsageBalance(projectId: string, path: string, res: ServerResponse, deps: AppDeps) {
  const { store, cfg } = deps;
  const since = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const [today, delivered, failed] = await Promise.all([
    store.countMessages({ projectId, since }),
    store.countUsage({ projectId, kind: "sms_delivered", since }),
    store.countMessages({ projectId, since, statuses: ["FAILED"] }),
  ]);
  if (path.startsWith("/v1/usage")) return json(res, 200, { ok: true, projectId, today: { messages: today, delivered, failed }, costPerSegmentCents: cfg.costPerSegmentCents });
  return json(res, 200, { ok: true, projectId, currency: "KES", balanceCents: 0, reservedCents: 0, note: "Prepaid credits are enabled per-project after carrier approval." });
}

async function handleAdmin(method: string, path: string, req: IncomingMessage, res: ServerResponse, deps: AppDeps) {
  const { cfg, store, engine } = deps;
  const requestLike = req as unknown as Request;
  const ipH = ipHash(cfg, requestLike);

  if (method === "POST" && path === "/v1/projects") {
    const body = await readJson(req);
    const name = str(body.name); const slug = str(body.slug) || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!name || !slug) return json(res, 400, { error: "Project name and slug are required.", code: "INVALID_INPUT" });
    const project = await store.createProject({ organizationId: str(body.organizationId) || "error302-org", name, slug, env: str(body.env) === "TEST" ? "TEST" : "LIVE", dailyLimit: typeof body.dailyLimit === "number" ? body.dailyLimit : undefined });
    await store.addAudit({ actorType: "admin", actorId: "admin", projectId: project.id, action: "project.created", entity: "project", entityId: project.id, detail: slug, ipHash: ipH });
    return json(res, 201, { ok: true, project });
  }
  if (method === "GET" && path === "/v1/projects") {
    return json(res, 200, { ok: true, projects: await store.listProjects() });
  }
  const projectMatch = path.match(/^\/v1\/projects\/([^/]+)(?:\/(suspend|sms))?$/);
  if (projectMatch && method === "POST") {
    if (projectMatch[2] === "suspend") await store.suspendProject(projectMatch[1]);
    else if (projectMatch[2] === "sms") { const b = await readJson(req); await store.setProjectSms(projectMatch[1], bool(b.enabled)); }
    await store.addAudit({ actorType: "admin", actorId: "admin", projectId: projectMatch[1], action: `project.${projectMatch[2] ?? "update"}`, entity: "project", entityId: projectMatch[1], detail: "", ipHash: ipH });
    return json(res, 200, { ok: true, project: await store.getProject(projectMatch[1]) });
  }

  if (method === "POST" && path === "/v1/api-keys") {
    const body = await readJson(req);
    const projectId = str(body.projectId);
    const project = await store.getProject(projectId);
    if (!project) return json(res, 404, { error: "Project not found.", code: "NOT_FOUND" });
    const minted = await engine.mintApiKey({
      projectId, env: project.env,
      scopes: Array.isArray(body.scopes) ? body.scopes.filter((s): s is string => typeof s === "string") : [],
      label: str(body.label),
      expiresAt: typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null,
      ipAllowlist: Array.isArray(body.ipAllowlist) ? body.ipAllowlist.filter((s): s is string => typeof s === "string") : [],
    });
    await store.addAudit({ actorType: "admin", actorId: "admin", projectId, action: "api_key.created", entity: "api_key", entityId: minted.key.id, detail: minted.key.prefix, ipHash: ipH });
    return json(res, 201, { ok: true, apiKey: minted.key, secret: minted.secret, warning: "Store this secret now. It will not be shown again." });
  }
  if (method === "GET" && path === "/v1/api-keys") {
    const projectId = new URL(req.url ?? "/", "http://localhost").searchParams.get("projectId") ?? undefined;
    return json(res, 200, { ok: true, apiKeys: await store.listApiKeys(projectId) });
  }
  const keyMatch = path.match(/^\/v1\/api-keys\/([^/]+)$/);
  if (keyMatch && method === "DELETE") {
    await store.revokeApiKey(keyMatch[1]);
    await store.addAudit({ actorType: "admin", actorId: "admin", projectId: null, action: "api_key.revoked", entity: "api_key", entityId: keyMatch[1], detail: "", ipHash: ipH });
    return json(res, 200, { ok: true });
  }

  if (method === "POST" && path === "/v1/gateways/pair") {
    const body = await readJson(req);
    const minted = await engine.mintGatewayCredential({ projectId: str(body.projectId) || null, deviceName: str(body.deviceName) || "error302 Gateway", dailyLimit: typeof body.dailyLimit === "number" ? body.dailyLimit : undefined });
    await store.addAudit({ actorType: "admin", actorId: "admin", projectId: minted.gateway.projectId, action: "gateway.paired", entity: "gateway", entityId: minted.gateway.id, detail: minted.gateway.deviceName, ipHash: ipH });
    return json(res, 201, { ok: true, gateway: minted.gateway, deviceSecret: minted.deviceSecret, warning: "Enter this secret in the gateway app. It will not be shown again." });
  }
  if (method === "GET" && path === "/v1/gateways") {
    return json(res, 200, { ok: true, gateways: await store.listGateways() });
  }
  const gwAction = path.match(/^\/v1\/gateways\/([^/]+)\/(pause|resume|revoke)$/);
  if (gwAction && method === "POST") {
    const g = await store.getGateway(gwAction[1]);
    if (!g) return json(res, 404, { error: "Gateway not found.", code: "NOT_FOUND" });
    if (gwAction[2] === "pause") await store.updateGateway(g.id, { paused: true, status: "PAUSED" });
    if (gwAction[2] === "resume") await store.updateGateway(g.id, { paused: false, status: "ACTIVE" });
    if (gwAction[2] === "revoke") await store.updateGateway(g.id, { paused: true, status: "REVOKED", revokedAt: new Date() });
    await store.addAudit({ actorType: "admin", actorId: "admin", projectId: g.projectId, action: `gateway.${gwAction[2]}`, entity: "gateway", entityId: g.id, detail: "", ipHash: ipH });
    return json(res, 200, { ok: true });
  }

  if (method === "GET" && path === "/v1/admin/overview") {
    const since = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const [totalToday, delivered, failed, queued] = await Promise.all([
      store.countMessages({ since }),
      store.countMessages({ since, statuses: ["DELIVERED"] }),
      store.countMessages({ since, statuses: ["FAILED"] }),
      store.countMessages({ statuses: ["QUEUED", "ASSIGNED"] }),
    ]);
    const gateways = await store.listGateways();
    const live = gateways.filter((g) => g.status === "ACTIVE" && !g.paused && g.lastHeartbeatAt && g.lastHeartbeatAt.getTime() > Date.now() - 3 * 60_000).length;
    const successPct = delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 1000) / 10 : null;
    return json(res, 200, {
      ok: true,
      today: { total: totalToday, delivered, failed, queued, successPct, estimatedCostCents: totalToday * cfg.costPerSegmentCents },
      gateways: { total: gateways.length, live, paused: gateways.filter((g) => g.paused).length },
      projects: (await store.listProjects()).length,
      audit: (await store.listAudit(10)).map((a) => ({ action: a.action, entity: a.entity, entityId: a.entityId, detail: a.detail, createdAt: a.createdAt })),
    });
  }
  if (method === "GET" && path === "/v1/admin/messages") {
    const rows = await store.listMessages({ limit: 50 });
    return json(res, 200, { ok: true, messages: rows.map(publicMessage) });
  }
  if (method === "POST" && path === "/v1/admin/prune") {
    const pruned = await engine.prune();
    return json(res, 200, { ok: true, pruned });
  }
  if (method === "GET" && (path === "/v1/usage" || path === "/v1/balance")) {
    return json(res, 200, { ok: true, note: "Select a project via API key for scoped usage." });
  }
  void bearerToken;
  return json(res, 404, { error: "Admin route not found.", code: "NOT_FOUND" });
}

export function startServer(deps: AppDeps = createApp()) {
  const server = createServer(createHandler(deps));
  server.listen(deps.cfg.port, deps.cfg.host, () => {
    console.log(`error302-connect listening on http://${deps.cfg.host}:${deps.cfg.port} (store=${deps.store.kind}, mock=${deps.cfg.allowMock})`);
  });
  return server;
}

import { pathToFileURL } from "node:url";
const isMain = typeof process !== "undefined" && !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) startServer();
