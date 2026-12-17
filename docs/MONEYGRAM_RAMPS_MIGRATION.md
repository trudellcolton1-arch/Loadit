# MoneyGram Ramps migration (SEP-10/SEP-24 → widget + API keys)

Internal engineering doc. **Never copy any of this into public or user-facing
copy**: the partnership is not announced until cash-in is live in production.
The wallet keeps saying "cash network".

## What changed

| Before (SEP) | After (Ramps) |
| --- | --- |
| SEP-10 challenge from the anchor, signed by the wallet | Loadit-issued ownership challenge (`/api/ramps/challenge` + `/verify`) → short-lived proof token |
| SEP-24 interactive URL opened in an iframe/popup | Ramps widget (`RampsSDK.createRamps`) embedded in `/app`, session from `/api/ramps/session` |
| Status via `GET /transaction` on the anchor | `GET /api/ramps/status?id=` → `GET /v1/transactions/{id}/status?sync=true` |
| Nothing pushed to us | Signed webhooks at `POST /api/webhooks/moneygram-ramps` (stored, deduped, reconciled) |
| Cash-out payment built from SEP-24 fields | Payment built from the widget's `onSignTransaction` payload (`Memo.id`, issuer by `requiredNetwork`) |

The SEP-10/24 code stays compiled and reachable behind `RAMPS_LEGACY_SEP=1`
(wallet) and the old practice path (`/api/practice/moneygram` without `ramps`).
It is removed in a later PR once MoneyGram confirms the cutover.

## Architecture

```
/app (PWA, browser key)                     Loadit API (Next.js, nodejs runtime)              MoneyGram Ramps
─────────────────────────                   ──────────────────────────────────────            ────────────────
1. POST /api/ramps/challenge {account} ───▶ WebAuth.buildChallengeTx (Loadit key)
   sign with wallet key
2. POST /api/ramps/challenge/verify ──────▶ verify signers → HMAC proof (15 min)
3. POST /api/ramps/session {mode} ────────▶ x-api-key secret ─────────────────────────────▶ POST /v1/sessions
   ◀── sessionToken, widgetUrl(mode), public config
4. load {widgetHost}/sdk/index.global.js, createRamps({sessionToken, widgetUrl, wallet, …}).open()
   onTransactionCreated ──▶ POST /api/ramps/transactions (register id ↔ wallet)
   onSignTransaction  (cash-out) → lib/wallet/stellar.ts sendUsdcPayment (Memo.id, issuer, requiredNetwork)
5. GET /api/ramps/status?id= ─────────────▶ GET /v1/transactions/{id}/status?sync=true ──▶
                                            POST /api/webhooks/moneygram-ramps ◀──────────── signed webhook
                                            verify Ed25519 → store event (dedupe) → sync poll
                                            → cash-in completed → MoneyGramDoor.webhook(intake_confirmed)
                                              (MONEYGRAM_CASH_IN_CERT gate decides: confirmed | gated)
```

Modules:

- `lib/ramps/config.ts` env parsing, per-environment hosts, key/env coherence, webhook host, public config.
- `lib/ramps/client.ts` typed REST client (`createSession`, `getTransactionStatus`, `listTransactions`), secret-scrubbed errors.
- `lib/ramps/ownership.ts` wallet-ownership challenge + proof (MoneyGram does not verify ownership; we must).
- `lib/ramps/status.ts` Ramps API status vocabulary, terminal rules, webhook vocabulary (Stellar vs multichain), dedupe key.
- `lib/ramps/webhook.ts` signature header parsing and Ed25519 verification (`t.host.rawBody`), freshness window.
- `lib/ramps/webhookHandler.ts` transport-free processing (401/400/503/200), reconciliation, door hook.
- `lib/ramps/store.ts` `ramps_transaction` + `ramps_webhook_event` (Postgres via `RAIL_DATABASE_URL`, in-memory fallback).
- `lib/ramps/stellarPayment.ts` resolves the cash-out sign payload into an exact Stellar payment.
- `lib/ramps/practice.ts` founder practice (sandbox only) for the Expo WebView.
- `lib/wallet/ramps.ts`, `app/app/_components/RampsWidget.tsx`, `RampsTxStatus.tsx`, `useWallet.ts` wallet side.
- `mobile/components/MgPlaygroundWeb.tsx` React Native WebView postMessage contract.

## Environment variables (names only)

| Name | Scope | Purpose |
| --- | --- | --- |
| `MONEYGRAM_RAMPS_ENV` | all | `sandbox` (default) or `production`. Decides hosts, webhook key, Stellar network. |
| `MONEYGRAM_RAMPS_SECRET_KEY` | server | `ramps_sk_sbox_…` / `ramps_sk_prod_…`. Must match the env or config is refused. |
| `MONEYGRAM_RAMPS_PUBLIC_KEY` | server | `ramps_pk_…`, informational. |
| `MONEYGRAM_RAMPS_BASE_URL` | server | Optional https override of the REST base; must be a `*.moneygram.com` host. |
| `MONEYGRAM_RAMPS_WEBHOOK_HOST` | server | Host of the registered webhook URL; default `loadit.net`. Bare host only. |
| `MONEYGRAM_RAMPS_WEBHOOK_PUBLIC_KEY` | server | Optional override of MoneyGram's signing key (G… strkey). |
| `RAMPS_CHALLENGE_SECRET` | server | Signs the ownership challenge and HMACs the proof. Falls back to `STELLAR_SIGNING_SECRET`. |
| `RAMPS_LEGACY_SEP` | server | `1` keeps the wallet on SEP-10/24. |
| `RAIL_DATABASE_URL` | server | Existing. Required in production for durable webhook dedupe and records. |
| `MONEYGRAM_CASH_IN_CERT` | server | Existing hard gate. Real cash-in confirmation only when exactly `CLEARED`. |

Sandbox keys live in Vercel **Preview/Development** scope only. Production keys are
added by hand at cutover, never by code and never before MoneyGram confirms activation.

## Webhook URL rules

- Registered URL: `https://loadit.net/api/webhooks/moneygram-ramps` (production) and the
  same path on the Preview deployment for sandbox tests.
- Signature header: `Signature: t=<unix seconds>,s=<base64 Ed25519>` over the exact string
  `"{t}.{host}.{raw body}"`. `host` is the bare host (no scheme, port, or path) and must equal
  `MONEYGRAM_RAMPS_WEBHOOK_HOST`.
- Verified with the per-environment public key (sandbox/production constants in `lib/ramps/config.ts`).
- Freshness: `t` older than 65 minutes or more than 5 minutes in the future is rejected. Redeliveries
  within the window replay the original `t` and are accepted; dedupe is on `id + status + sub_statuses`.
- Reply codes: 200 after the event is stored (duplicates 200 at once), 401 bad signature, 400 unparsable
  body, 503 when the store fails so MoneyGram redelivers.
- The webhook value is never acted on directly. A matched event triggers a `sync=true` status poll and
  our record takes the API's status. Stellar payloads (no `network`) use SEP-24 words; multichain
  payloads use uppercase MoneyGram words; unknown values just mean "poll".
- Cloudflare: allow MoneyGram's webhook POSTs through the WAF for this path (no challenge).

## Sandbox testing

1. Preview env has `MONEYGRAM_RAMPS_ENV=sandbox`, the sandbox secret key, and `MONEYGRAM_RAMPS_WEBHOOK_HOST`.
   Note: the webhook host must be the host MoneyGram actually posts to. For a Preview URL
   (`*.vercel.app`) set the variable to that host or signatures will not verify.
2. Open `/app` on the Preview deployment at 390px, create or unlock a wallet (testnet), tap Load cash,
   pick an amount, Start cash-in. The widget opens inside the app.
3. Complete the sandbox KYC, take the reference number, and mark it paid in MoneyGram's Playground.
4. The status screen polls `/api/ramps/status` every 6 s and stops at `completed` (cash-in) or
   `paid_out` (cash-out). Activity lists transactions from `/api/ramps/transactions`.
5. Cash out: the widget asks the wallet to sign; the wallet pays the exact USDC amount with `Memo.id`.
6. Webhooks: register the Preview URL in the MoneyGram portal, then check Vercel logs for
   `[ramps-webhook]` lines (never contain secrets) and the `ramps_webhook_event` table.
7. Founder practice (Expo): `POST /api/practice/moneygram {ramps:true, mode}` (owner-gated) returns a
   session for the server-held testnet wallet; the Rail screen opens it in a WebView. This path refuses
   `MONEYGRAM_RAMPS_ENV=production` and any payload naming mainnet.

`npm test` covers signature verification, config guards, client headers/error mapping,
status vocabulary, cash-out payment resolution, ownership proof, idempotent and
out-of-order webhook processing, and the certification gate. Tests make no network calls.

## Go-live checklist

- [ ] Playground certification transactions (cash-in and cash-out) completed with MoneyGram.
- [ ] Product fees configured in the MoneyGram partner portal.
- [ ] KYB / compliance approval received; production activation confirmed in writing.
- [ ] Production webhook URL `https://loadit.net/api/webhooks/moneygram-ramps` registered; WAF allowance in place.
- [ ] Production env vars set by hand in Vercel **Production** scope: `MONEYGRAM_RAMPS_ENV=production`,
      production secret/public keys, `MONEYGRAM_RAMPS_WEBHOOK_HOST=loadit.net`, `RAMPS_CHALLENGE_SECRET`.
- [ ] `RAIL_DATABASE_URL` set and `db/migrations/002_ramps.sql` applied (`scripts/railMigrate.ts` pattern).
- [ ] `MONEYGRAM_CASH_IN_CERT=CLEARED` is set **only** after all of the above. Until then cash-in
      confirmations stay "gated".
- [ ] Only after first real production transactions: update user-facing copy (names stay off the public site).
- [ ] Follow-up PR: remove SEP-10/24 code, `RAMPS_LEGACY_SEP`, and the SEP practice path.

## Open questions for MoneyGram

- Exact `sessionToken` lifetime and whether a session can be reused after the widget closes.
- Whether webhooks for Stellar transactions ever carry `network`, and the full `sub_statuses` list.
- Whether `walletAddress` is always present on `GET /v1/transactions/{id}/status` (we rely on it to adopt
  unknown ids safely).
- Sandbox rate limits for `sync=true` polling.
