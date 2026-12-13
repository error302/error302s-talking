# error302 Connect — API reference (v1)

Base URL: `https://<host>/v1` (dev: `http://127.0.0.1:3100/v1`).
All responses are JSON. Errors: `{ "error": string, "code": string }` with a
matching HTTP status.

## Authentication

| Caller | Credential | Header |
|---|---|---|
| Project server | API key (`e302_test_…` / `e302_live_…`) | `Authorization: Bearer …` |
| Gateway device | device secret issued at pairing | `Authorization: Bearer …` |
| Admin | `E302_ADMIN_TOKEN` | `Authorization: Bearer …` or `x-admin-token` |

Keys are hashed at rest and shown once at issuance. Scopes are per-key:
`otp:request`, `otp:verify`, `sms:send`, `sms:read`.

## OTP

### POST /otp/request
`{ phone, purpose?, appName?, locale?, sessionRef? }` → `{ ok, challengeId, expiresAt, cooldownSeconds, messageId }`
Generates a 6-digit code (HMAC-stored), queues the SMS. 60 s resend cooldown,
5 min expiry. Rate-limited per phone/IP/project.

### POST /otp/verify
`{ challengeId, code, purpose? }` → `{ ok, verified: true, challengeId, phone, purpose }`
Constant-time compare; max 5 attempts; marks VERIFIED atomically. Does **not**
consume — the caller must consume after its account action succeeds.

### POST /otp/resend
Same input as request.

### POST /otp/cancel
`{ challengeId }` → cancels a pending challenge + queued message.

### POST /otp/consume
`{ challengeId }` → VERIFIED→CONSUMED. Single-use: replay returns 409/401.

## SMS (generic — disabled per project until approved)

### POST /sms/send
`{ to, body, from?, idempotencyKey?, priority?, ttlSeconds? }` (or
`Idempotency-Key` header) → `{ ok, message }`. Idempotent: same key returns
the original message instead of sending twice.

### GET /sms/messages · GET /sms/messages/:id · GET /sms/messages/:id/status
Project-scoped. Status enum:
`QUEUED ASSIGNED PROCESSING SUBMITTED DELIVERED FAILED EXPIRED CANCELLED UNKNOWN`.
SUBMITTED ≠ DELIVERED; uncertain outcomes stay UNKNOWN and are never auto-resent.

## Gateway device

### POST /gateways/heartbeat
`{ batteryLevel?, networkName?, simLabel?, queuedLocal?, submitted?, delivered?, failed?, paused? }`
→ `{ ok, paused, dailyLimit, sentToday }`

### POST /gateways/jobs/claim
`{ max? }` → `{ ok, jobs: [{ id, to, body, claimToken, segments, expiresAt }] }`
Atomic claim (`FOR UPDATE SKIP LOCKED` in Postgres). Body is decrypted only
for the claiming gateway.

### POST /gateways/jobs/:id/status
`{ claimToken, outcome: SUBMITTED|DELIVERED|FAILED|UNKNOWN, detail? }`

### GET /gateways/configuration
Returns the gateway’s own limits/status + recommended poll intervals.

## Admin (admin token required)

- `POST /projects` `{ name, env?: TEST|LIVE, dailyLimit? }` · `GET /projects`
- `POST /projects/:id/sms` `{ enabled }` · `POST /projects/:id/suspend`
- `POST /api-keys` `{ projectId, scopes?, label?, expiresAt?, ipAllowlist? }`
  → `{ apiKey, secret, warning }` (secret shown once)
- `GET /api-keys?projectId=` · `DELETE /api-keys/:id` (revoke)
- `POST /gateways/pair` `{ projectId?, deviceName, dailyLimit? }`
  → `{ gateway, deviceSecret, warning }` (shown once)
- `GET /gateways` · `POST /gateways/:id/pause|resume|revoke`
- `GET /admin/overview` — today’s totals, success %, live gateways, audit tail
- `GET /admin/messages` — recent messages (phone masked)
- `POST /admin/prune` — expire challenges/messages past retention

## Usage / balance / health

- `GET /usage` · `GET /balance` — admin token, or the project’s own API key
  (scoped to that project). Money is integer KES cents.
- `GET /health` — `{ ok, store, production, mockAllowed, gatewayLive, supportedCountries, time }`
