# error302 Connect

Our proprietary SMS gateway and phone-authentication platform, owned by
error302 Labs. No Africa's Talking, Twilio, Firebase, Vonage or any other SMS
aggregator is involved: codes are generated here, queued here, and sent by our
own authorised Android gateway phone over its SIM.

Mireli (passenger web, Passenger and Driver apps) is the first consumer. The
service is tenant-aware (organisations → projects → API keys) so further
error302 Labs products can plug in with their own restricted credentials.

**Status:** Phases 1–4 implemented and tested locally (API + OTP engine +
Android gateway APK + Mireli integration + admin dashboard). Real SMS delivery
requires an authorised SIM/operator and a paired physical gateway — see
“Going live” below. Nothing is faked: without a live gateway, OTP requests
stay queued and verification cannot succeed.

## Layout

```
error302-connect/
├── src/                 TypeScript API (Node http, no framework dependency)
│   ├── server.ts        HTTP routing + admin routes
│   ├── delivery.ts      OTP + SMS delivery engine (queue, claim, retry)
│   ├── store.ts         store interface + in-memory store (dev/tests)
│   ├── store-prisma.ts  PostgreSQL store (production)
│   ├── auth.ts          API-key / gateway-credential / admin-token auth
│   ├── crypto.ts        OTP generation, HMAC digests, AES-256-GCM payloads
│   ├── phone.ts         E.164 normalisation (libphonenumber-js)
│   ├── providers.ts     AndroidGateway / GsmModem / DirectCarrier / Mock contracts
│   └── worker.ts        prune + liveness loop
├── prisma/
│   ├── schema.prisma    all 19 platform entities
│   └── migrations/      init migration
├── apps/
│   ├── android-gateway/ error302 Gateway (Kotlin/Compose) — the sending phone
│   └── admin-dashboard/ Next.js control panel (this repo)
├── tests/               vitest (21 tests)
├── docker-compose.yml   Postgres + API + worker (KES 0 local stack)
└── Dockerfile
```

## Run it (development, no real SMS)

```bash
# 1. Database (optional for a quick smoke test — in-memory store works too)
docker compose up -d postgres        # 127.0.0.1:5433

# 2. Secrets (generate fresh; 32+ chars / 64 hex)
cp .env.example .env                  # fill E302_OTP_SECRET, E302_ENCRYPTION_KEY, E302_ADMIN_TOKEN
export $(grep -v '^#' .env | xargs)   # or use your secret manager

# 3. Migrate + run
npx prisma migrate deploy
npm run dev                           # http://127.0.0.1:3100
curl http://127.0.0.1:3100/v1/health
```

Without `DATABASE_URL` the API uses an in-memory store (dev/tests only) so you
can smoke-test with: `PORT=3100 npm run dev`.

Admin dashboard: `cd apps/admin-dashboard && npm install && npm run dev`
(port 3200). Sign in with the API URL + `E302_ADMIN_TOKEN`.

## API summary

Base: `https://<your-host>/v1`. Keys: `e302_test_…` / `e302_live_…`, hashed at
rest, shown once. Gateway devices authenticate with their own device secret.

| Area | Endpoints |
|---|---|
| OTP | `POST /otp/request`, `/otp/verify`, `/otp/resend`, `/otp/cancel`, `/otp/consume` |
| SMS | `POST /sms/send`, `GET /sms/messages`, `GET /sms/messages/:id`, `GET /sms/messages/:id/status` |
| Gateway | `POST /gateways/pair` (admin), `POST /gateways/heartbeat`, `POST /gateways/jobs/claim`, `POST /gateways/jobs/:id/status`, `GET /gateways/configuration` |
| Admin | `POST/GET /projects`, `POST /projects/:id/sms`, `POST /projects/:id/suspend`, `POST/GET /api-keys`, `DELETE /api-keys/:id`, `GET /admin/overview`, `GET /admin/messages`, `POST /admin/prune` |
| Usage | `GET /usage`, `GET /balance`, `GET /health` |

OTP flow is two-step by design: `/verify` (PENDING→VERIFIED, atomic) then
`/consume` (VERIFIED→CONSUMED) after the consuming app’s account action
succeeds — so a code can never be replayed. Generic SMS stays disabled per
project until an admin enables it.

## Mireli integration

Mireli’s server talks to Connect; browsers and apps never hold a Connect key.

```
msafiri-web/src/lib/connect/sms-provider.ts   server-only client
msafiri-web/src/lib/passenger-auth.ts         SMS → Connect, email unchanged
msafiri-web/src/lib/driver/auth.ts            SMS → Connect, email unchanged
```

Set on the Mireli server only: `E302_CONNECT_BASE_URL`, `E302_API_KEY`
(least-privilege scopes: `otp:request`, `otp:verify`). Passenger and driver
phone sign-in share this contract; email sign-in, accounts, bookings,
payments and sessions are untouched. Driver onboarding/approval gates are
preserved — a verified phone code never creates an approved driver.

## Android gateway

`apps/android-gateway` (package `io.error302.gateway`) is a standalone app —
not part of Mireli Driver/Passenger. Pair it from the admin dashboard
(Gateways → Pair device), enter the one-time device secret, grant SMS
permission, and keep it running. It polls outbound HTTPS (no public IP
needed), sends via `SmsManager` with explicit SIM selection, dedupes jobs
locally, and reports SUBMITTED/DELIVERED/FAILED honestly — DELIVERED only on
a real delivery report.

Build (Temurin JDK 21 required — JDK 26 breaks this Gradle version):

```bash
export JAVA_HOME=/tmp/jdk21/jdk-21.0.13.1+2   # or your JDK 21 path
./gradlew :app:testDebugUnitTest :app:assembleDebug --offline
```

## Testing

```bash
npm test            # Connect: phone, OTP lifecycle, idempotency, claim, retry, auth
npm run typecheck
make -C apps/android-gateway test   # or the gradle command above
```

Mireli: `cd ../msafiri-web && npx vitest run tests/passenger-auth.test.ts tests/http-security.test.ts …`

## Going live (checklist — no step may be skipped)

1. **Operator authorisation:** confirm in writing that the gateway SIM’s plan
   permits automated OTP messaging at our volumes. Do not run against a
   consumer plan that forbids it, and do not circumvent carrier limits.
2. **HTTPS:** serve Connect behind TLS (Caddy/nginx) at a public origin; the
   gateway and Mireli must only ever use `https://` in production.
3. **Secrets:** strong `E302_OTP_SECRET` (never rotate casually — it signs
   live challenges), `E302_ENCRYPTION_KEY`, `E302_ADMIN_TOKEN`; store in the
   deployment secret store, never commit.
4. **Migrations:** `npx prisma migrate deploy` against managed Postgres;
   schedule encrypted backups + a tested restore.
5. **Mireli keys:** issue a `e302_live_…` key scoped to `otp:request`,
   `otp:verify` only; set `E302_API_KEY` on the Mireli server.
6. **Controlled test:** pair the physical gateway, send one OTP to a consenting
   number, verify SUBMITTED → DELIVERED, spending limits behaving.
7. **Regulatory:** before any commercial/external use, establish Communications
   Authority of Kenya licensing, sender-ID approval and Data Protection Act
   obligations. Public registration and paid messaging stay disabled until then.

## Security notes

- OTPs: 6-digit `randomInt`, HMAC-SHA256 at rest, constant-time compare,
  5 attempts, 60 s resend cooldown, per-phone/account/IP limits, no OTP in logs.
- Message payloads encrypted at rest (AES-256-GCM); phone numbers masked in
  admin views and logs.
- API keys/gateway secrets hashed; shown once; revocable with audit trail.
- `MockProvider` is test-only and refused in production (`E302_ALLOW_MOCK`).
- Money is integer cents everywhere; ledger supports reserve/settle/refund.

## KE phone normalisation

`0712345678`, `0112345678`, `254712345678`, `+254712345678` all resolve to one
canonical `+254…` identity (libphonenumber-js + KE mobile guard).
