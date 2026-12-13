"use client";

import { useCallback, useEffect, useState } from "react";
import {
  api,
  saveBase,
  saveToken,
  storedBase,
  storedToken,
  type ApiKeyRow,
  type Gateway,
  type MessageRow,
  type Overview,
  type Project,
} from "@/lib/client";

type Tab = "overview" | "gateways" | "projects" | "messages" | "security";

const fmt = (n: number) => n.toLocaleString("en-KE");
const kes = (cents: number) => `KES ${(cents / 100).toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" }) : "—");

function badge(status: string) {
  const cls = ["DELIVERED", "ACTIVE"].includes(status)
    ? ""
    : ["FAILED", "REVOKED", "EXPIRED"].includes(status)
      ? "bad"
      : ["QUEUED", "ASSIGNED", "PROCESSING", "SUBMITTED", "PENDING", "PAUSED", "UNKNOWN"].includes(status)
        ? "warn"
        : "mute";
  return <span className={`e302-badge ${cls}`}>{status}</span>;
}

export default function AdminPage() {
  const [signedIn, setSignedIn] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // sign-in form
  const [baseInput, setBaseInput] = useState("");
  const [tokenInput, setTokenInput] = useState("");

  // data
  const [overview, setOverview] = useState<Overview | null>(null);
  const [gateways, setGateways] = useState<Gateway[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyRow[]>([]);
  const [messages, setMessages] = useState<MessageRow[]>([]);

  // forms
  const [pairName, setPairName] = useState("error302 Gateway");
  const [pairLimit, setPairLimit] = useState("500");
  const [pairProject, setPairProject] = useState("");
  const [pairSecret, setPairSecret] = useState("");
  const [projectName, setProjectName] = useState("");
  const [projectEnv, setProjectEnv] = useState<"TEST" | "LIVE">("TEST");
  const [keyProject, setKeyProject] = useState("");
  const [keyLabel, setKeyLabel] = useState("");
  const [keyScopes, setKeyScopes] = useState<string[]>(["otp:request", "otp:verify"]);
  const [newSecret, setNewSecret] = useState("");

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const [ov, gw, pr, ks, ms] = await Promise.all([
        api.overview(),
        api.gateways(),
        api.projects(),
        api.apiKeys(),
        api.messages(),
      ]);
      setOverview(ov);
      setGateways(gw.gateways);
      setProjects(pr.projects);
      setApiKeys(ks.apiKeys);
      setMessages(ms.messages);
      if (!keyProject && pr.projects[0]) setKeyProject(pr.projects[0].id);
      if (!pairProject && pr.projects[0]) setPairProject(pr.projects[0].id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load Connect data. Check the API URL and admin token.");
    }
  }, [keyProject, pairProject]);

  useEffect(() => {
    const t = storedToken();
    setBaseInput(storedBase());
    setTokenInput(t);
    if (t) {
      setSignedIn(true);
      void loadAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function signIn() {
    setBusy(true);
    setError("");
    saveBase(baseInput.trim());
    saveToken(tokenInput.trim());
    try {
      const health = await api.health();
      if (!health.ok) throw new Error("Connect did not report healthy.");
      setSignedIn(true);
      await loadAll();
    } catch (cause) {
      saveToken("");
      setSignedIn(false);
      setError(cause instanceof Error ? cause.message : "Sign-in failed. Check the API URL and admin token.");
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    saveToken("");
    setSignedIn(false);
    setOverview(null);
    setTokenInput("");
  }

  async function run(action: () => Promise<unknown>, after?: () => void) {
    setBusy(true);
    setError("");
    try {
      await action();
      after?.();
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  if (!signedIn) {
    return (
      <div className="e302-wrap">
        <div className="e302-signin">
          <div className="e302-brand"><span className="dot">e3</span><span>error302 Connect<small>Control panel</small></span></div>
          <h1>Sign in to Connect admin</h1>
          <p className="e302-muted">
            Enter the Connect API URL and the admin token (<code>E302_ADMIN_TOKEN</code> on the server). The token stays in this
            browser tab only and is sent with every admin request. Never share it.
          </p>
          <div className="stack">
            <label>
              <span className="e302-muted">Connect API URL</span>
              <input className="e302-input" placeholder="https://connect.example.test (blank = same origin)" value={baseInput} onChange={(e) => setBaseInput(e.target.value)} />
            </label>
            <label>
              <span className="e302-muted">Admin token</span>
              <input className="e302-input" type="password" autoComplete="off" placeholder="E302_ADMIN_TOKEN" value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} />
            </label>
            <button className="e302-btn mint" disabled={busy || !tokenInput.trim()} onClick={() => void signIn()}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            {error && <div className="e302-error" role="alert">{error}</div>}
          </div>
        </div>
      </div>
    );
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "gateways", label: "Gateways" },
    { id: "projects", label: "Projects & keys" },
    { id: "messages", label: "Messages" },
    { id: "security", label: "Security & audit" },
  ];

  return (
    <div className="e302-wrap">
      <header className="e302-topbar">
        <div className="e302-brand"><span className="dot">e3</span><span>error302 Connect<small>Control panel</small></span></div>
        <nav className="e302-tabs" role="tablist" aria-label="Connect sections">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className="e302-tab" onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
          <button className="e302-tab" onClick={signOut}>Sign out</button>
        </nav>
      </header>

      {error && <div className="e302-error" role="alert">{error}</div>}

      {tab === "overview" && overview && (
        <>
          <div className="e302-cards">
            <div className="e302-card"><h3>Messages today</h3><div className="num">{fmt(overview.today.total)}</div><div className="sub">{fmt(overview.today.queued)} awaiting delivery</div></div>
            <div className="e302-card"><h3>Delivered</h3><div className="num">{fmt(overview.today.delivered)}</div><div className="sub">{overview.today.successPct === null ? "No settled outcomes yet" : `${overview.today.successPct}% success`}</div></div>
            <div className="e302-card"><h3>Failed</h3><div className="num">{fmt(overview.today.failed)}</div><div className="sub">Settled failures today</div></div>
            <div className="e302-card"><h3>Live gateways</h3><div className="num">{overview.gateways.live}/{overview.gateways.total}</div><div className="sub">{overview.gateways.paused} paused</div></div>
            <div className="e302-card"><h3>Projects</h3><div className="num">{overview.projects}</div><div className="sub">API keys issued per project</div></div>
            <div className="e302-card"><h3>Est. spend today</h3><div className="num">{kes(overview.today.estimatedCostCents)}</div><div className="sub">At configured per-segment rate</div></div>
          </div>
          <section className="e302-panel">
            <h2>Recent audit activity</h2>
            {overview.audit.length === 0 ? <p className="e302-muted">No admin actions recorded yet.</p> : (
              <table className="e302-table">
                <thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Detail</th></tr></thead>
                <tbody>
                  {overview.audit.map((a, i) => (
                    <tr key={i}><td>{when(a.createdAt)}</td><td><code>{a.action}</code></td><td>{a.entity}</td><td>{a.detail || "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="e302-row" style={{ marginTop: 12 }}>
              <span className="e302-muted grow0">Cleanup expired challenges and stale jobs:</span>
              <button className="e302-btn ghost grow0" disabled={busy} onClick={() => void run(() => api.prune())}>Run prune</button>
              <button className="e302-btn ghost grow0" disabled={busy} onClick={() => void loadAll()}>Refresh</button>
            </div>
          </section>
        </>
      )}

      {tab === "gateways" && (
        <>
          <section className="e302-panel">
            <h2>Pair a gateway device</h2>
            <p className="e302-muted">Creates a device credential shown once. Enter it in the error302 Gateway app, then install the APK on the authorised phone.</p>
            <div className="e302-row">
              <label>Device name<input className="e302-input" value={pairName} onChange={(e) => setPairName(e.target.value)} /></label>
              <label>Project
                <select className="e302-select" value={pairProject} onChange={(e) => setPairProject(e.target.value)}>
                  <option value="">(platform-wide)</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label>Daily limit<input className="e302-input" inputMode="numeric" value={pairLimit} onChange={(e) => setPairLimit(e.target.value)} /></label>
              <button className="e302-btn mint grow0" disabled={busy || !pairName.trim()} onClick={() => void run(async () => {
                const res = await api.pairGateway({ projectId: pairProject || undefined, deviceName: pairName.trim(), dailyLimit: Number(pairLimit) || undefined });
                setPairSecret(res.deviceSecret);
              })}>Pair device</button>
            </div>
            {pairSecret && (
              <div>
                <p className="e302-ok">Gateway paired. Copy this device secret into the Gateway app now — it will not be shown again.</p>
                <div className="e302-secret">{pairSecret}</div>
              </div>
            )}
          </section>
          <section className="e302-panel">
            <h2>Gateway devices</h2>
            {gateways.length === 0 ? <p className="e302-muted">No gateways paired yet. Pair the authorised phone to start sending.</p> : (
              <table className="e302-table">
                <thead><tr><th>Device</th><th>Status</th><th>SIM / network</th><th>Battery</th><th>Today</th><th>Last heartbeat</th><th>Actions</th></tr></thead>
                <tbody>
                  {gateways.map((g) => (
                    <tr key={g.id}>
                      <td><strong>{g.deviceName}</strong><div className="e302-muted">{g.id}</div></td>
                      <td>{badge(g.status)}{g.paused && <span className="e302-badge warn"> paused</span>}</td>
                      <td>{g.simLabel ?? "—"}<div className="e302-muted">{g.networkName ?? "—"}</div></td>
                      <td>{g.batteryLevel === null ? "—" : `${g.batteryLevel}%`}</td>
                      <td>{fmt(g.sentToday)} / {fmt(g.dailyLimit)}</td>
                      <td>{when(g.lastHeartbeatAt)}</td>
                      <td>
                        <div className="e302-row">
                          {g.paused
                            ? <button className="e302-btn ghost grow0" disabled={busy} onClick={() => void run(() => api.gatewayAction(g.id, "resume"))}>Resume</button>
                            : <button className="e302-btn ghost grow0" disabled={busy} onClick={() => void run(() => api.gatewayAction(g.id, "pause"))}>Pause</button>}
                          <button className="e302-btn danger grow0" disabled={busy} onClick={() => void run(() => api.gatewayAction(g.id, "revoke"))}>Revoke</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {tab === "projects" && (
        <>
          <section className="e302-panel">
            <h2>Create project</h2>
            <div className="e302-row">
              <label>Project name<input className="e302-input" placeholder="Mireli" value={projectName} onChange={(e) => setProjectName(e.target.value)} /></label>
              <label>Environment
                <select className="e302-select" value={projectEnv} onChange={(e) => setProjectEnv(e.target.value as "TEST" | "LIVE")}>
                  <option value="TEST">Test</option>
                  <option value="LIVE">Live</option>
                </select>
              </label>
              <button className="e302-btn mint grow0" disabled={busy || !projectName.trim()} onClick={() => void run(async () => {
                const res = await api.createProject({ name: projectName.trim(), env: projectEnv });
                setProjectName("");
                setKeyProject(res.project.id);
              })}>Create project</button>
            </div>
            <p className="e302-muted" style={{ marginTop: 8 }}>Generic SMS stays disabled until you approve it per project below (carrier authorisation required first).</p>
          </section>
          <section className="e302-panel">
            <h2>Projects</h2>
            {projects.length === 0 ? <p className="e302-muted">No projects yet.</p> : (
              <table className="e302-table">
                <thead><tr><th>Project</th><th>Env</th><th>Generic SMS</th><th>Daily limit</th><th>Actions</th></tr></thead>
                <tbody>
                  {projects.map((p) => (
                    <tr key={p.id}>
                      <td><strong>{p.name}</strong><div className="e302-muted">{p.slug}</div></td>
                      <td>{badge(p.env)}{p.suspendedAt && <span className="e302-badge bad"> suspended</span>}</td>
                      <td>{p.smsEnabled ? <span className="e302-badge">enabled</span> : <span className="e302-badge mute">disabled</span>}</td>
                      <td>{fmt(p.dailyLimit)}</td>
                      <td>
                        <div className="e302-row">
                          <button className="e302-btn ghost grow0" disabled={busy} onClick={() => void run(() => api.setProjectSms(p.id, !p.smsEnabled))}>{p.smsEnabled ? "Disable SMS" : "Enable SMS"}</button>
                          <button className="e302-btn danger grow0" disabled={busy || !!p.suspendedAt} onClick={() => void run(() => api.suspendProject(p.id))}>Suspend</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="e302-panel">
            <h2>Issue API key</h2>
            <div className="e302-row">
              <label>Project
                <select className="e302-select" value={keyProject} onChange={(e) => setKeyProject(e.target.value)}>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label>Label<input className="e302-input" placeholder="Mireli server (live)" value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} /></label>
              <button className="e302-btn mint grow0" disabled={busy || !keyProject} onClick={() => void run(async () => {
                const res = await api.createApiKey({ projectId: keyProject, label: keyLabel.trim() || undefined, scopes: keyScopes });
                setNewSecret(res.secret);
              })}>Issue key</button>
            </div>
            <div style={{ marginTop: 10 }} className="e302-muted">
              Scopes: {["otp:request", "otp:verify", "sms:send", "sms:read"].map((s) => (
                <label key={s} style={{ marginRight: 12 }}>
                  <input type="checkbox" checked={keyScopes.includes(s)} onChange={(e) => setKeyScopes((cur) => e.target.checked ? [...cur, s] : cur.filter((x) => x !== s))} /> {s}
                </label>
              ))}
            </div>
            {newSecret && (
              <div>
                <p className="e302-ok">Key issued. Store it in the server secret store now (e.g. Mireli&rsquo;s <code>E302_API_KEY</code>) — it will not be shown again.</p>
                <div className="e302-secret">{newSecret}</div>
              </div>
            )}
          </section>
          <section className="e302-panel">
            <h2>API keys</h2>
            {apiKeys.length === 0 ? <p className="e302-muted">No keys issued yet.</p> : (
              <table className="e302-table">
                <thead><tr><th>Prefix</th><th>Label</th><th>Scopes</th><th>Status</th><th>Last used</th><th>Actions</th></tr></thead>
                <tbody>
                  {apiKeys.map((k) => (
                    <tr key={k.id}>
                      <td><code>{k.prefix}…</code></td>
                      <td>{k.label || "—"}</td>
                      <td>{k.scopes.join(", ") || "—"}</td>
                      <td>{badge(k.status)}</td>
                      <td>{when(k.lastUsedAt)}</td>
                      <td><button className="e302-btn danger" disabled={busy || k.status !== "ACTIVE"} onClick={() => void run(() => api.revokeApiKey(k.id))}>Revoke</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {tab === "messages" && (
        <section className="e302-panel">
          <h2>Recent messages</h2>
          <p className="e302-muted">Phone numbers are masked. SUBMITTED means the radio accepted the send — only DELIVERED confirms handset delivery.</p>
          {messages.length === 0 ? <p className="e302-muted">No messages yet.</p> : (
            <table className="e302-table">
              <thead><tr><th>To</th><th>Status</th><th>Segments</th><th>Retries</th><th>Cost</th><th>Created</th></tr></thead>
              <tbody>
                {messages.map((m) => (
                  <tr key={m.id}>
                    <td><code>{m.to}</code>{m.failureCode && <div className="e302-muted">{m.failureCode}</div>}</td>
                    <td>{badge(m.status)}</td>
                    <td>{m.segments}</td>
                    <td>{m.retryCount}</td>
                    <td>{kes(m.costCents)}</td>
                    <td>{when(m.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button className="e302-btn ghost" style={{ marginTop: 12 }} disabled={busy} onClick={() => void loadAll()}>Refresh</button>
        </section>
      )}

      {tab === "security" && overview && (
        <>
          <section className="e302-panel">
            <h2>Security posture</h2>
            <div className="e302-cards">
              <div className="e302-card"><h3>API keys</h3><div className="num">{apiKeys.filter((k) => k.status === "ACTIVE").length}</div><div className="sub">active · {apiKeys.filter((k) => k.status !== "ACTIVE").length} revoked/expired</div></div>
              <div className="e302-card"><h3>Gateways</h3><div className="num">{gateways.filter((g) => g.status === "REVOKED").length}</div><div className="sub">revoked devices</div></div>
              <div className="e302-card"><h3>Live gateways</h3><div className="num">{overview.gateways.live}</div><div className="sub">heartbeat within 3 minutes</div></div>
            </div>
            <p className="e302-muted">
              OTP codes are HMAC-hashed, single-use, 5-minute expiry, max 5 attempts, 60-second resend cooldown. API keys are
              hashed and shown once. Gateway secrets are per-device and revocable. Rotate keys from Projects &amp; keys; revoke a
              gateway immediately if a device is lost.
            </p>
          </section>
          <section className="e302-panel">
            <h2>Audit log (latest)</h2>
            {overview.audit.length === 0 ? <p className="e302-muted">No audit events yet.</p> : (
              <table className="e302-table">
                <thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Detail</th></tr></thead>
                <tbody>
                  {overview.audit.map((a, i) => (
                    <tr key={i}><td>{when(a.createdAt)}</td><td><code>{a.action}</code></td><td>{a.entity}</td><td>{a.detail || "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
