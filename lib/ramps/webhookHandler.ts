/**
 * MONEYGRAM RAMPS — webhook processing (transport-free, fully testable).
 *
 * Order of operations, from the docs and the master plan:
 *   1. verify the Ed25519 signature over t.host.rawBody         → 401 on failure
 *   2. parse the body (only now)                                → 400 if not a transaction
 *   3. store the event durably, deduped on id+status+sub_statuses
 *                                                               → 503 if storing fails
 *      (MoneyGram redelivers on non-200; duplicates answer 200 immediately)
 *   4. find our record by mgiTransactionId; if we have the Ramps id, reconcile
 *      with GET /v1/transactions/{id}/status?sync=true — the webhook value is
 *      never acted on directly
 *   5. on a verified cash-in "completed", hand the MoneyGram door an
 *      intake_confirmed event with partnerTxId = mgiTransactionId. The door's
 *      certification gate (MONEYGRAM_CASH_IN_CERT) decides: CLEARED → confirmed,
 *      anything else → gated (recorded, no real money confirmed).
 *   6. answer 200 — fast; everything above is bounded by the client timeout.
 *
 * Events arrive out of order and repeat. Our record's status is only ever
 * set from the sync poll, so an old webhook can never regress it.
 */
import { CertificationGateError } from "../rail/errors";
import { MoneyGramDoor } from "../rail/doors/moneygram";
import { createRampsClient, RampsApiError, type RampsClient } from "./client";
import { rampsConfig, type RampsConfig } from "./config";
import { interpretWebhookStatus, isSettledCashIn, kindFromWebhook, webhookDedupeKey, type WebhookTransaction } from "./status";
import { defaultRampsStore, type LoaditConfirmation, type RampsStore, type RampsTransactionRecord } from "./store";
import { parseWebhookBody, verifyWebhookSignature } from "./webhook";

export interface WebhookProcessResult {
  status: 200 | 400 | 401 | 503;
  body: {
    ok: boolean;
    reason?: string;
    duplicate?: boolean;
    matched?: boolean;
    reconciled?: boolean;
    /** Ramps API status after reconciliation (never the webhook vocabulary). */
    rampsStatus?: string;
    confirmation?: LoaditConfirmation;
    hint?: string;
    durable?: boolean;
  };
}

/** Confirms a settled cash-in through the rail door. Returns how the gate decided. */
export type CashInConfirmer = (rec: RampsTransactionRecord) => Promise<LoaditConfirmation>;

export interface ProcessWebhookDeps {
  store?: RampsStore;
  config?: RampsConfig;
  /** null = skip reconciliation (not configured). Default: a client from env. */
  client?: RampsClient | null;
  confirmCashIn?: CashInConfirmer;
  nowMs?: number;
  /** Non-secret diagnostics sink; defaults to console.warn in production code. */
  log?: (line: string) => void;
}

let sharedDoor: MoneyGramDoor | null = null;

/**
 * Default confirmer: open (idempotently) a door intake for this Ramps
 * transaction and ask the door to confirm it. BaseDoor.webhook throws
 * CertificationGateError unless MONEYGRAM_CASH_IN_CERT=CLEARED — that is the
 * hard gate and it stays untouched here.
 */
export function doorCashInConfirmer(door?: MoneyGramDoor): CashInConfirmer {
  return async (rec) => {
    const d = door ?? (sharedDoor ??= new MoneyGramDoor());
    const amountUsd = Number(rec.amount);
    const intake = await d.create({
      paymentId: `ramps:${rec.rampsTxId}`,
      amountUsd: Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd : 0,
      asset: "USDC",
      idempotencyKey: `ramps:${rec.rampsTxId}:intake`,
    });
    try {
      await d.webhook({ internalRef: intake.internalRef, type: "intake_confirmed", partnerTxId: rec.mgiTxId ?? undefined });
      return "confirmed";
    } catch (e) {
      if (e instanceof CertificationGateError) return "gated";
      throw e;
    }
  };
}

function defaultClient(cfg: RampsConfig): RampsClient | null {
  if (!cfg.ok) return null;
  try {
    return createRampsClient({ config: cfg });
  } catch {
    return null;
  }
}

export interface ProcessWebhookInput {
  signatureHeader: string | null | undefined;
  rawBody: string;
}

export async function processRampsWebhook(input: ProcessWebhookInput, deps: ProcessWebhookDeps = {}): Promise<WebhookProcessResult> {
  const cfg = deps.config ?? rampsConfig();
  const log = deps.log ?? ((line: string) => console.warn(`[ramps-webhook] ${line}`));
  const nowMs = deps.nowMs ?? Date.now();

  // Without a valid config we cannot know which environment's key signed it.
  if (!cfg.ok) return { status: 503, body: { ok: false, reason: "not_configured" } };

  const verified = verifyWebhookSignature({
    signatureHeader: input.signatureHeader,
    rawBody: input.rawBody,
    host: cfg.webhookHost,
    publicKey: cfg.webhookPublicKey,
    nowMs,
  });
  if (!verified.ok) return { status: 401, body: { ok: false, reason: verified.reason } };

  const parsed = parseWebhookBody(input.rawBody);
  if (!parsed.ok) return { status: 400, body: { ok: false, reason: parsed.reason } };
  const tx: WebhookTransaction = parsed.transaction;

  const store = deps.store ?? defaultRampsStore();
  const dedupeKey = webhookDedupeKey(tx);
  let duplicate = false;
  try {
    ({ duplicate } = await store.recordWebhookEvent({
      dedupeKey,
      mgiTxId: tx.id,
      status: tx.status,
      subStatuses: tx.sub_statuses ?? [],
      signedAt: verified.t,
      receivedAt: new Date(nowMs).toISOString(),
      rawBody: input.rawBody,
    }));
  } catch (e) {
    log(`store failed: ${e instanceof Error ? e.name : "error"}`);
    return { status: 503, body: { ok: false, reason: "store_failed" } };
  }

  const { hint } = interpretWebhookStatus(tx);
  if (duplicate) return { status: 200, body: { ok: true, duplicate: true, hint, durable: store.durable } };

  const rec = await store.findByMgiTxId(tx.id);
  if (!rec) {
    // Nothing of ours references this MoneyGram id (yet). The event is stored;
    // a later status poll from the wallet reconciles on its own.
    return { status: 200, body: { ok: true, duplicate: false, matched: false, hint, durable: store.durable } };
  }

  const receivedAt = new Date(nowMs).toISOString();
  let next: RampsTransactionRecord = { ...rec, lastWebhookStatus: tx.status, lastWebhookAt: receivedAt, updatedAt: receivedAt };

  const client = deps.client === undefined ? defaultClient(cfg) : deps.client;
  let reconciled = false;
  if (client) {
    try {
      const live = await client.getTransactionStatus(rec.rampsTxId, { sync: true });
      next = {
        ...next,
        status: live.status,
        lastStatusAt: receivedAt,
        referenceNumber: live.referenceNumber ?? next.referenceNumber,
        mgiTxId: next.mgiTxId ?? live.mgiTransactionId ?? null,
      };
      reconciled = true;
    } catch (e) {
      log(`status sync failed for ${rec.rampsTxId}: ${e instanceof RampsApiError ? e.code : "error"}`);
    }
  }

  // Door hook: only on a cash-in the Ramps API itself reports as completed.
  const kind = kindFromWebhook(tx.kind) ?? rec.kind;
  if (reconciled && kind === "cash-in" && isSettledCashIn(next.status) && next.loaditConfirmation !== "confirmed") {
    const confirm = deps.confirmCashIn ?? doorCashInConfirmer();
    try {
      next = { ...next, loaditConfirmation: await confirm(next) };
    } catch (e) {
      log(`door confirm failed for ${rec.rampsTxId}: ${e instanceof Error ? e.name : "error"}`);
    }
  }

  try {
    await store.upsertTransaction(next);
  } catch (e) {
    // The event itself is stored; a failed record update is retried by the
    // next webhook or status poll. Still 200: we must not trigger redelivery
    // of an event we already hold.
    log(`record update failed for ${rec.rampsTxId}: ${e instanceof Error ? e.name : "error"}`);
  }

  return {
    status: 200,
    body: {
      ok: true,
      duplicate: false,
      matched: true,
      reconciled,
      rampsStatus: next.status,
      confirmation: next.loaditConfirmation,
      hint,
      durable: store.durable,
    },
  };
}
