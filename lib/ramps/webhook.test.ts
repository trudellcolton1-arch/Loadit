import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { parseSignatureHeader, verifyWebhookSignature, signWebhook, parseWebhookBody, WEBHOOK_MAX_AGE_MS, WEBHOOK_MAX_SKEW_MS } from "./webhook";

// A keypair generated here stands in for MoneyGram's signer. No real key is involved.
const signer = Keypair.random();
const PUB = signer.publicKey();
const HOST = "loadit.net";
const BODY = JSON.stringify({ transaction: { id: "mgi-1", kind: "deposit", status: "pending_anchor", amount_in: "20.00" } });
const NOW = 1_800_000_000_000; // ms
const T = Math.floor(NOW / 1000) - 30;

function verify(header: string | null, body = BODY, host = HOST, nowMs = NOW) {
  return verifyWebhookSignature({ signatureHeader: header, rawBody: body, host, publicKey: PUB, nowMs });
}

test("header parsing splits on the first '=' only and keeps base64 padding", () => {
  const p = parseSignatureHeader("t=1787932754,s=abc+/def==");
  assert.deepEqual(p, { t: "1787932754", s: "abc+/def==" });
  assert.equal(parseSignatureHeader("s=abc"), null);
  assert.equal(parseSignatureHeader("t=abc,s=def"), null);
  assert.equal(parseSignatureHeader(""), null);
  assert.equal(parseSignatureHeader(null), null);
});

test("a genuine signature verifies", () => {
  const r = verify(signWebhook(signer.secret(), T, HOST, BODY));
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.t, T);
});

test("padding '=' in s does not break verification", () => {
  // Find a signature whose base64 ends in '=' (varies by body); try bodies until one does.
  for (let i = 0; i < 50; i++) {
    const body = JSON.stringify({ transaction: { id: `mgi-${i}`, kind: "deposit", status: "completed", n: "x".repeat(i) } });
    const header = signWebhook(signer.secret(), T, HOST, body);
    if (header.endsWith("=")) {
      assert.ok(verify(header, body).ok);
      return;
    }
  }
  assert.ok(true, "Ed25519 signatures are 64 bytes → base64 always ends with '=' padding");
});

test("tampered body is rejected", () => {
  const header = signWebhook(signer.secret(), T, HOST, BODY);
  const r = verify(header, BODY.replace("20.00", "2000.00"));
  assert.deepEqual(r, { ok: false, reason: "bad_signature" });
});

test("wrong host (scheme, port, or other domain) is rejected", () => {
  const header = signWebhook(signer.secret(), T, HOST, BODY);
  assert.equal(verify(header, BODY, "loadit.net:443").ok, false);
  assert.equal(verify(header, BODY, "https://loadit.net").ok, false);
  assert.equal(verify(header, BODY, "evil.example").ok, false);
});

test("missing / malformed header and wrong signer are rejected", () => {
  assert.deepEqual(verify(null), { ok: false, reason: "missing_signature" });
  assert.deepEqual(verify("nonsense"), { ok: false, reason: "bad_header" });
  assert.deepEqual(verify(`t=${T},s=not-base64-at-all`), { ok: false, reason: "bad_signature" });
  const other = Keypair.random();
  assert.deepEqual(verify(signWebhook(other.secret(), T, HOST, BODY)), { ok: false, reason: "bad_signature" });
});

test("freshness: stale beyond 65 min and future beyond 5 min are rejected; replay inside the window passes", () => {
  const tStale = Math.floor((NOW - WEBHOOK_MAX_AGE_MS) / 1000) - 5;
  assert.deepEqual(verify(signWebhook(signer.secret(), tStale, HOST, BODY)), { ok: false, reason: "stale" });
  const tFuture = Math.floor((NOW + WEBHOOK_MAX_SKEW_MS) / 1000) + 5;
  assert.deepEqual(verify(signWebhook(signer.secret(), tFuture, HOST, BODY)), { ok: false, reason: "future" });
  // A retry 59 minutes later replays the original t: still valid.
  const tOrig = Math.floor(NOW / 1000);
  const header = signWebhook(signer.secret(), tOrig, HOST, BODY);
  assert.ok(verify(header, BODY, HOST, NOW + 59 * 60 * 1000).ok);
  // Slight clock skew into the future is tolerated.
  assert.ok(verify(signWebhook(signer.secret(), tOrig + 60, HOST, BODY)).ok);
});

test("body parsing: Stellar payloads need only id/kind/status; sub_statuses kept", () => {
  const ok = parseWebhookBody(BODY);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.transaction.id, "mgi-1");
    assert.equal(ok.transaction.network, undefined);
  }
  const sub = parseWebhookBody(JSON.stringify({ transaction: { id: "a", kind: "withdrawal", status: "PROCESSING", network: "SOL", sub_statuses: ["HOLD - INTERNAL REVIEW"] } }));
  assert.ok(sub.ok && sub.transaction.sub_statuses?.[0] === "HOLD - INTERNAL REVIEW");
  assert.deepEqual(parseWebhookBody("{not json"), { ok: false, reason: "invalid_json" });
  assert.deepEqual(parseWebhookBody("{}"), { ok: false, reason: "missing_transaction" });
  assert.deepEqual(parseWebhookBody(JSON.stringify({ transaction: { id: "a" } })), { ok: false, reason: "missing_fields" });
});
