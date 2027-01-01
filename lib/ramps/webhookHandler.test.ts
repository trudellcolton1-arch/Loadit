import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { processRampsWebhook, doorCashInConfirmer } from "./webhookHandler";
import { MemoryRampsStore, type RampsTransactionRecord } from "./store";
import { rampsConfig } from "./config";
import { signWebhook } from "./webhook";
import type { RampsClient, RampsTransactionStatus } from "./client";
import { MoneyGramDoor } from "../rail/doors/moneygram";

// Test signer standing in for MoneyGram; its public key is injected via the override var.
const signer = Keypair.random();
const CFG = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: "ramps_sk_sbox_testonly000000", MONEYGRAM_RAMPS_WEBHOOK_PUBLIC_KEY: signer.publicKey() });
const NOW = 1_800_000_000_000;
const T = Math.floor(NOW / 1000) - 10;
const quiet = () => undefined;

function event(tx: Record<string, unknown>) {
  const rawBody = JSON.stringify({ transaction: tx });
  return { rawBody, signatureHeader: signWebhook(signer.secret(), T, "loadit.net", rawBody) };
}

function record(over: Partial<RampsTransactionRecord> = {}): RampsTransactionRecord {
  const now = new Date(NOW).toISOString();
  return { rampsTxId: "ramps-1", mgiTxId: "mgi-1", walletAddress: "GWALLET", kind: "cash-in", status: "committed", lastStatusAt: now, lastWebhookStatus: null, lastWebhookAt: null, referenceNumber: null, amount: "20", env: "sandbox", loaditConfirmation: "none", createdAt: now, updatedAt: now, ...over };
}

function fakeClient(statuses: string[] | ((id: string) => string)): RampsClient & { calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  const next = (id: string) => (typeof statuses === "function" ? statuses(id) : statuses[Math.min(i++, statuses.length - 1)]);
  return {
    calls,
    apiBase: "https://playground.xramps.moneygram.com/api",
    async createSession() { throw new Error("unused"); },
    async getTransactionStatus(id: string): Promise<RampsTransactionStatus> { calls.push(id); return { id, status: next(id), raw: {} } as RampsTransactionStatus; },
    async listTransactions() { return []; },
  };
}

test("not configured → 503 before touching the body", async () => {
  const r = await processRampsWebhook(event({ id: "x", kind: "deposit", status: "completed" }), { config: rampsConfig({}), store: new MemoryRampsStore(), log: quiet });
  assert.equal(r.status, 503);
});

test("bad signature → 401 and nothing stored; bad body → 400 after a good signature", async () => {
  const store = new MemoryRampsStore();
  const ev = event({ id: "x", kind: "deposit", status: "completed" });
  const r = await processRampsWebhook({ ...ev, rawBody: ev.rawBody + " " }, { config: CFG, store, nowMs: NOW, log: quiet, client: null });
  assert.equal(r.status, 401);
  assert.equal((await store.listWebhookEvents()).length, 0);
  const raw = JSON.stringify({ hello: "world" });
  const bad = await processRampsWebhook({ rawBody: raw, signatureHeader: signWebhook(signer.secret(), T, "loadit.net", raw) }, { config: CFG, store, nowMs: NOW, log: quiet, client: null });
  assert.equal(bad.status, 400);
});

test("idempotent: same id+status is stored once and replays answer 200 duplicate; sub_statuses make a new event", async () => {
  const store = new MemoryRampsStore();
  const ev = event({ id: "mgi-1", kind: "deposit", status: "pending_anchor" });
  const a = await processRampsWebhook(ev, { config: CFG, store, nowMs: NOW, log: quiet, client: null });
  const b = await processRampsWebhook(ev, { config: CFG, store, nowMs: NOW + 1000, log: quiet, client: null });
  assert.equal(a.status, 200);
  assert.equal(a.body.duplicate, false);
  assert.equal(b.status, 200);
  assert.equal(b.body.duplicate, true);
  assert.equal((await store.listWebhookEvents("mgi-1")).length, 1);
  const c = await processRampsWebhook(event({ id: "mgi-1", kind: "deposit", status: "pending_anchor", network: "SOL", sub_statuses: ["HOLD"] }), { config: CFG, store, nowMs: NOW, log: quiet, client: null });
  assert.equal(c.body.duplicate, false);
  assert.equal((await store.listWebhookEvents("mgi-1")).length, 2);
});

test("unknown MoneyGram id → 200 unmatched; store failure → 503 so MoneyGram retries", async () => {
  const store = new MemoryRampsStore();
  const r = await processRampsWebhook(event({ id: "nobody", kind: "deposit", status: "completed" }), { config: CFG, store, nowMs: NOW, log: quiet, client: null });
  assert.equal(r.status, 200);
  assert.equal(r.body.matched, false);
  const broken = new MemoryRampsStore();
  broken.recordWebhookEvent = async () => { throw new Error("pg down"); };
  const f = await processRampsWebhook(event({ id: "x", kind: "deposit", status: "completed" }), { config: CFG, store: broken, nowMs: NOW, log: quiet, client: null });
  assert.equal(f.status, 503);
});

test("matched event reconciles from the API, never from the webhook value; out-of-order events cannot regress", async () => {
  const store = new MemoryRampsStore();
  await store.upsertTransaction(record());
  const client = fakeClient(["completed", "completed"]);
  const confirmations: string[] = [];
  const deps = { config: CFG, store, client, log: quiet, confirmCashIn: async (rec: RampsTransactionRecord) => { confirmations.push(rec.mgiTxId ?? ""); return "gated" as const; } };
  // The "completed" webhook arrives first…
  const done = await processRampsWebhook(event({ id: "mgi-1", kind: "deposit", status: "completed" }), { ...deps, nowMs: NOW });
  assert.equal(done.body.reconciled, true);
  assert.equal(done.body.rampsStatus, "completed");
  assert.equal(done.body.confirmation, "gated");
  assert.deepEqual(confirmations, ["mgi-1"]);
  // …then a stale "pending_anchor" is redelivered late. Status stays what the API says.
  const late = await processRampsWebhook(event({ id: "mgi-1", kind: "deposit", status: "pending_anchor" }), { ...deps, nowMs: NOW + 5000 });
  assert.equal(late.body.rampsStatus, "completed");
  assert.equal((await store.getTransaction("ramps-1"))?.status, "completed");
  assert.equal((await store.getTransaction("ramps-1"))?.lastWebhookStatus, "pending_anchor");
  assert.deepEqual(client.calls, ["ramps-1", "ramps-1"]);
});

test("the door is only asked on a cash-in the API reports completed; cash-outs never touch it", async () => {
  const store = new MemoryRampsStore();
  await store.upsertTransaction(record());
  await store.upsertTransaction(record({ rampsTxId: "ramps-2", mgiTxId: "mgi-2", kind: "cash-out" }));
  let asked = 0;
  const confirm = async () => { asked++; return "confirmed" as const; };
  await processRampsWebhook(event({ id: "mgi-1", kind: "deposit", status: "completed" }), { config: CFG, store, client: fakeClient(["awaiting_funds"]), log: quiet, confirmCashIn: confirm, nowMs: NOW });
  assert.equal(asked, 0, "webhook says completed but API says awaiting_funds → no confirmation");
  await processRampsWebhook(event({ id: "mgi-2", kind: "withdrawal", status: "completed" }), { config: CFG, store, client: fakeClient(["completed"]), log: quiet, confirmCashIn: confirm, nowMs: NOW });
  assert.equal(asked, 0, "cash-out completed is pickup-ready, not a Loadit confirmation");
  // When status sync fails we do not confirm either.
  const failing = fakeClient(() => { throw new Error("boom"); });
  const r = await processRampsWebhook(event({ id: "mgi-1", kind: "deposit", status: "completed", sub_statuses: ["x"] }), { config: CFG, store, client: failing, log: quiet, confirmCashIn: confirm, nowMs: NOW });
  assert.equal(r.status, 200);
  assert.equal(r.body.reconciled, false);
  assert.equal(asked, 0);
});

test("certification gate still refuses: door confirmer reports gated unless CLEARED, and is idempotent", async () => {
  const gated = doorCashInConfirmer(new MoneyGramDoor({ certification: () => "IN_FLIGHT" }));
  assert.equal(await gated(record()), "gated");
  assert.equal(await gated(record()), "gated");
  const cleared = doorCashInConfirmer(new MoneyGramDoor({ certification: () => "CLEARED" }));
  assert.equal(await cleared(record()), "confirmed");
  // Env-driven default: with the flag unset or anything but CLEARED, real cash stays refused.
  const prev = process.env.MONEYGRAM_CASH_IN_CERT;
  try {
    delete process.env.MONEYGRAM_CASH_IN_CERT;
    assert.equal(await doorCashInConfirmer(new MoneyGramDoor())(record({ rampsTxId: "ramps-env-1" })), "gated");
    process.env.MONEYGRAM_CASH_IN_CERT = "true";
    assert.equal(await doorCashInConfirmer(new MoneyGramDoor())(record({ rampsTxId: "ramps-env-2" })), "gated");
  } finally {
    if (prev === undefined) delete process.env.MONEYGRAM_CASH_IN_CERT;
    else process.env.MONEYGRAM_CASH_IN_CERT = prev;
  }
});
