# Real SMS test to 0701305081 — checklist and commands

Goal: send **one** real login code to `0701305081` through Mireli, by
error302 Connect, from the paired Gateway phone. No aggregator is used.

Safety rules for this test:

- Send only one code. Wait for the result before you send another one.
- Do not send many codes in a row. Do not bypass any carrier limit.
- If a message is `UNKNOWN` or `SUBMITTED`, do not resend it. Wait 5 minutes.
- `DELIVERED` is true only after a real delivery report. `SUBMITTED` only
  means the phone gave the message to the network.
- Never write a real key or device secret in git, chat, or a screenshot.
- The receiver, `0701305081`, must not be the gateway phone itself. If the
  gateway SIM number is also `0701305081`, use a second phone number for the
  test, or the phones cannot prove real delivery between two phones.

Stop now if you cannot tick step 0. Do not do the other steps.

## 0. Authorisation and airtime — first

- [ ] The SIM owner agreed, in writing where possible, that this SIM may send
      automatic login codes at this volume.
- [ ] The SIM plan allows it. The SIM has airtime or a bundle for SMS.
- [ ] The gateway phone is charged and has mobile data or Wi-Fi.
- [ ] You know which phone receives the code: `0701305081`.
- [ ] You will not use the same number as the receiver and the sender.

Values you must supply (no real values are in this file):

| Placeholder | Meaning |
|---|---|
| `<CONNECT_DOMAIN>` | Public HTTPS name for Connect, for example `connect.example.com` |
| `<ADMIN_TOKEN>` | `E302_ADMIN_TOKEN` from the Connect server only |
| `<PROJECT_ID>` | Project id returned when you create the project |
| `<LIVE_API_KEY>` | New `e302_live_…` key, shown once. Mireli server only. |
| `<DEVICE_SECRET>` | New gateway secret, shown once. Gateway phone only. |
| `<MESSAGE_ID>` | Message id returned by the OTP request |

## 1. Deploy Connect over HTTPS (production)

1. On a Linux server, put code at a folder and go into the Connect folder.

```bash
cd error302-connect
cp .env.example .env
chmod 600 .env
```

2. Fill `.env` on the server only. Generate fresh secrets on the server:

```bash
openssl rand -hex 32   # for E302_OTP_SECRET (use 32+ chars, keep it)
openssl rand -hex 32   # for E302_ENCRYPTION_KEY (64 hex chars)
openssl rand -hex 16   # for E302_ADMIN_TOKEN (32+ chars)
```

Set `DATABASE_URL` empty in `.env` is wrong for production. Docker Compose
sets the Postgres URL itself. Keep these lines:

```dotenv
NODE_ENV=production
E302_ALLOW_MOCK=false
E302_SUPPORTED_COUNTRIES=KE
E302_OTP_SECRET=<32+ random chars>
E302_ENCRYPTION_KEY=<64 hex chars>
E302_ADMIN_TOKEN=<32+ random chars>
E302_PG_PASSWORD=<strong password>
```

3. Start Postgres, the API, and the worker:

```bash
docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:3100/v1/health
```

Expect `HTTP 200`. The API container runs
`prisma migrate deploy` before it starts.

4. Put HTTPS in front with Caddy on the same server. Example `Caddyfile`:

```caddy
<CONNECT_DOMAIN> {
    reverse_proxy 127.0.0.1:3100
}
```

Then reload Caddy and test from outside the server:

```bash
curl -s https://<CONNECT_DOMAIN>/v1/health
```

Expect JSON with `ok:true`, `production:true`, `mockAllowed:false`, and
`gatewayLive:false` until the phone pairs. Use only `https://` after this
point. Never put the Gateway phone or Mireli Web on plain `http://` in
production.

## 2. Create the project, the Mireli key, and the gateway pairing

Run these on a trusted machine. Save each shown-once value at once in your
secret store. Do not paste real values into this repo.

```bash
CONNECT=https://<CONNECT_DOMAIN>
ADMIN="Authorization: Bearer <ADMIN_TOKEN>"
CT="Content-Type: application/json"

# Project. Save PROJECT_ID from the response.
curl -s -X POST "$CONNECT/v1/projects" -H "$ADMIN" -H "$CT" \
  -d '{"name":"Mireli","env":"LIVE","dailyLimit":20}'

# Mireli API key. Save the one-time `secret` as <LIVE_API_KEY>.
# Scopes are only otp:request and otp:verify. Generic SMS stays off.
curl -s -X POST "$CONNECT/v1/api-keys" -H "$ADMIN" -H "$CT" \
  -d '{"projectId":"<PROJECT_ID>","label":"Mireli Web","scopes":["otp:request","otp:verify"]}'

# Gateway pairing. Save the one-time `deviceSecret` as <DEVICE_SECRET>.
curl -s -X POST "$CONNECT/v1/gateways/pair" -H "$ADMIN" -H "$CT" \
  -d '{"projectId":"<PROJECT_ID>","deviceName":"Gateway phone","dailyLimit":20}'
```

## 3. Pair the Gateway APK on the authorised phone

1. Build or install the Gateway APK (`io.error302.gateway`):

```bash
adb install -r error302-connect/apps/android-gateway/app/build/outputs/apk/debug/app-debug.apk
```

Release build note: this debug APK is for the test. For daily use, build a
signed release APK and use that instead.

2. Open error302 Gateway. Allow SMS, phone state, and notifications.

3. On the **Pairing** tab enter:

- Server address: `https://<CONNECT_DOMAIN>`
- Device name: a clear name, for example `Gateway phone`
- Device secret: `<DEVICE_SECRET>`

4. Tap **Pair this device**. Wait for Connected, not the error text
   "Saved, but the server did not answer."

5. On the **Overview** tab turn Paused off. The text must say
   "Running — claiming messages".

6. Confirm the server sees the phone:

```bash
curl -s "$CONNECT/v1/health"
curl -s "$CONNECT/v1/admin/overview" -H "$ADMIN"
```

Expect `gatewayLive:true` and live gateways `>= 1`. Do not send the SMS
until both are true.

## 4. Set Mireli Web to use Connect

On the Mireli **server only** (never in a browser, app, or git), set:

```dotenv
E302_CONNECT_BASE_URL=https://<CONNECT_DOMAIN>
E302_API_KEY=<LIVE_API_KEY>
```

Then restart the Mireli Web process in your normal way. `msafiri-web` already
has these two names in `.env.example`. The browser must never see
`<LIVE_API_KEY>`. Email sign-in does not change.

## 5. Send one real code to 0701305081 and confirm arrival

Send one code only:

```bash
curl -s -X POST "$CONNECT/v1/otp/request" \
  -H "Authorization: Bearer <LIVE_API_KEY>" -H "$CT" \
  -d '{"phone":"+254701305081","purpose":"login","appName":"Mireli"}'
```

Save `messageId` as `<MESSAGE_ID>`. It must not contain the code.

Watch the state:

```bash
curl -s "$CONNECT/v1/sms/messages/<MESSAGE_ID>/status" \
  -H "Authorization: Bearer <LIVE_API_KEY>"
```

Good path: `QUEUED → ASSIGNED → PROCESSING → SUBMITTED → DELIVERED`.
Wait for the code on the receiving phone `0701305081`. Read the code from
that phone only. Do not look for the code in logs, screenshots, or chat.

Confirm in Mireli:

1. Open Mireli login and choose phone sign-in.
2. Enter `0701305081` and request the code (or use it from the curl above,
   only once).
3. Type the code from the receiving phone within 5 minutes.
4. Finish setup. You must land on the Mireli home page.

Then check the message is `DELIVERED` in step 5's status command. If it
stays `SUBMITTED` or `UNKNOWN`, the code may still arrive, but do not claim
delivery and do not resend. Wait 5 minutes for expiry.

## 6. Stop or undo

- Wrong code or wrong phone: wait for expiry. Do not try many codes.
- Revoke a key: `DELETE $CONNECT/v1/api-keys/<KEY_ID>` with `<ADMIN_TOKEN>`.
- Stop a gateway: `POST $CONNECT/v1/gateways/<GATEWAY_ID>/revoke` with
  `<ADMIN_TOKEN>`, and unpair it in the app.
- Generic SMS remains off for this project until an admin turns it on.
