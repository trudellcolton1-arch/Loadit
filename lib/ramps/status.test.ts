import assert from "node:assert/strict";
import { test } from "node:test";
import { interpretWebhookStatus, webhookPayloadFamily, webhookDedupeKey, isTerminalRampsStatus, describeRampsStatus, kindFromWebhook } from "./status";

test("Stellar payloads (no network) use the SEP-24 vocabulary", () => {
  assert.equal(webhookPayloadFamily({}), "stellar");
  assert.deepEqual(interpretWebhookStatus({ status: "pending_anchor" }), { family: "stellar", hint: "in_progress" });
  assert.deepEqual(interpretWebhookStatus({ status: "pending_user_transfer_complete" }), { family: "stellar", hint: "ready_for_pickup" });
  assert.deepEqual(interpretWebhookStatus({ status: "completed" }), { family: "stellar", hint: "completed" });
  assert.deepEqual(interpretWebhookStatus({ status: "refunded" }), { family: "stellar", hint: "refunded" });
  assert.deepEqual(interpretWebhookStatus({ status: "something_new" }), { family: "stellar", hint: "poll" });
});

test("multichain payloads (network present) use uppercase MoneyGram statuses, matched exactly", () => {
  assert.equal(webhookPayloadFamily({ network: "SOL" }), "multichain");
  assert.equal(interpretWebhookStatus({ status: "IN TRANSIT", network: "SOL" }).hint, "in_progress");
  assert.equal(interpretWebhookStatus({ status: "AVAILABLE", network: "SOL" }).hint, "ready_for_pickup");
  assert.equal(interpretWebhookStatus({ status: "DELIVERED", network: "SOL" }).hint, "completed");
  assert.equal(interpretWebhookStatus({ status: "RECEIVED", network: "SOL" }).hint, "completed");
  assert.equal(interpretWebhookStatus({ status: "REFUNDED", network: "SOL" }).hint, "refunded");
  assert.equal(interpretWebhookStatus({ status: "REJECTED", network: "ETH" }).hint, "failed");
  // MoneyGram falls back to a lowercase SEP value when it cannot look itself up.
  assert.equal(interpretWebhookStatus({ status: "pending_user_transfer_complete", network: "SOL" }).hint, "ready_for_pickup");
  assert.equal(interpretWebhookStatus({ status: "WHATEVER", network: "SOL" }).hint, "poll");
});

test("dedupe key = id + status + sorted sub_statuses", () => {
  assert.equal(webhookDedupeKey({ id: "a", status: "PROCESSING", sub_statuses: ["B", "A"] }), "a|PROCESSING|A,B");
  assert.equal(webhookDedupeKey({ id: "a", status: "PROCESSING", sub_statuses: ["A", "B"] }), webhookDedupeKey({ id: "a", status: "PROCESSING", sub_statuses: ["B", "A"] }));
  assert.notEqual(webhookDedupeKey({ id: "a", status: "PROCESSING" }), webhookDedupeKey({ id: "a", status: "PROCESSING", sub_statuses: ["A"] }));
  assert.notEqual(webhookDedupeKey({ id: "a", status: "completed" }), webhookDedupeKey({ id: "a", status: "pending_anchor" }));
});

test("Ramps API terminal rules: cash-in stops at completed, cash-out continues to paid_out", () => {
  assert.equal(isTerminalRampsStatus("completed", "cash-in"), true);
  assert.equal(isTerminalRampsStatus("funds_received", "cash-in"), false);
  assert.equal(isTerminalRampsStatus("completed", "cash-out"), false);
  assert.equal(isTerminalRampsStatus("funds_received", "cash-out"), false);
  assert.equal(isTerminalRampsStatus("paid_out", "cash-out"), true);
  assert.equal(isTerminalRampsStatus("refunded", "cash-out"), true);
  assert.equal(isTerminalRampsStatus("refund_failed", "cash-out"), true);
  assert.equal(isTerminalRampsStatus("quote_expired", "cash-in"), true);
  assert.equal(isTerminalRampsStatus("failed", "cash-out"), true);
});

test("status copy never names the partner and distinguishes pickup-ready from done", () => {
  const ready = describeRampsStatus("completed", "cash-out");
  assert.match(ready.title, /pickup/i);
  assert.equal(ready.step, 3);
  const done = describeRampsStatus("paid_out", "cash-out");
  assert.equal(done.step, 4);
  const settled = describeRampsStatus("completed", "cash-in");
  assert.equal(settled.tone, "good");
  for (const s of ["created", "committed", "awaiting_funds", "funds_received", "completed", "paid_out", "quote_expired", "failed", "refunded", "refund_failed", "unknown_value"]) {
    for (const k of ["cash-in", "cash-out"] as const) {
      const v = describeRampsStatus(s, k);
      assert.doesNotMatch(`${v.title} ${v.detail}`, /moneygram/i);
    }
  }
  assert.equal(kindFromWebhook("deposit"), "cash-in");
  assert.equal(kindFromWebhook("withdrawal"), "cash-out");
  assert.equal(kindFromWebhook("other"), null);
});
