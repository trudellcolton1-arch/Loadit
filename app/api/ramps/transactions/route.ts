import { limit } from "@/lib/ratelimit";
import { json, publicRecord, readJson, requireProof, requireRampsConfig } from "@/lib/ramps/routeHelpers";
import { defaultRampsStore, type RampsTransactionRecord } from "@/lib/ramps/store";
import type { RampsKind } from "@/lib/ramps/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Transactions the wallet started, bound to the proven wallet address.
 *
 *   POST { proof?, id, mgiTransactionId?, type: "cash-in"|"cash-out", amount?, status?, referenceNumber? }
 *     Called from onTransactionCreated / onComplete. Persists the Ramps id and
 *     MoneyGram's id (the webhook correlation key). Idempotent upsert.
 *   GET  (x-ramps-proof) → { ok, transactions: [...] } for the proven wallet.
 *
 * A record always belongs to the wallet whose proof registered it; another
 * wallet can neither see nor overwrite it.
 */

const ID = /^[A-Za-z0-9_.:-]{6,128}$/;

export async function POST(req: Request) {
  const limited = limit(req, "ramps-tx-register", 30);
  if (limited) return limited;

  const body = await readJson<{ proof?: unknown; id?: unknown; mgiTransactionId?: unknown; type?: unknown; amount?: unknown; status?: unknown; referenceNumber?: unknown }>(req);
  const auth = requireProof(req, body);
  if (!auth.ok) return auth.res;
  const conf = requireRampsConfig();
  if (!conf.ok) return conf.res;

  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!ID.test(id)) return json({ ok: false, reason: "invalid_id" }, 422);
  const kind: RampsKind | null = body?.type === "cash-in" || body?.type === "on-ramp" ? "cash-in" : body?.type === "cash-out" || body?.type === "off-ramp" ? "cash-out" : null;
  if (!kind) return json({ ok: false, reason: "invalid_type" }, 422);
  const mgi = typeof body?.mgiTransactionId === "string" && ID.test(body.mgiTransactionId.trim()) ? body.mgiTransactionId.trim() : null;
  const amount = typeof body?.amount === "number" && Number.isFinite(body.amount) ? String(body.amount) : typeof body?.amount === "string" && /^\d+(\.\d+)?$/.test(body.amount) ? body.amount : null;
  const status = typeof body?.status === "string" && body.status.trim() ? body.status.trim().slice(0, 40) : "created";
  const referenceNumber = typeof body?.referenceNumber === "string" && body.referenceNumber.trim() ? body.referenceNumber.trim().slice(0, 64) : null;

  const store = defaultRampsStore();
  const now = new Date().toISOString();
  let existing: RampsTransactionRecord | null = null;
  try {
    existing = await store.getTransaction(id);
  } catch {
    return json({ ok: false, reason: "store_unavailable" }, 503);
  }
  if (existing && existing.walletAddress !== auth.proof.account) return json({ ok: false, reason: "not_found" }, 404);

  const rec: RampsTransactionRecord = existing
    ? {
        ...existing,
        mgiTxId: existing.mgiTxId ?? mgi,
        amount: existing.amount ?? amount,
        referenceNumber: referenceNumber ?? existing.referenceNumber,
        // The widget's status is only trusted when nothing authoritative is known yet.
        status: existing.status === "created" ? status : existing.status,
        updatedAt: now,
      }
    : {
        rampsTxId: id,
        mgiTxId: mgi,
        walletAddress: auth.proof.account,
        kind,
        status,
        lastStatusAt: now,
        lastWebhookStatus: null,
        lastWebhookAt: null,
        referenceNumber,
        amount,
        env: conf.cfg.env,
        loaditConfirmation: "none",
        createdAt: now,
        updatedAt: now,
      };
  try {
    await store.upsertTransaction(rec);
  } catch {
    return json({ ok: false, reason: "store_unavailable" }, 503);
  }
  return json({ ok: true, transaction: publicRecord(rec), durable: store.durable });
}

export async function GET(req: Request) {
  const limited = limit(req, "ramps-tx-list", 60);
  if (limited) return limited;
  const auth = requireProof(req);
  if (!auth.ok) return auth.res;
  const conf = requireRampsConfig();
  if (!conf.ok) return conf.res;
  try {
    const list = await defaultRampsStore().listByWallet(auth.proof.account, 100);
    return json({ ok: true, transactions: list.map(publicRecord) });
  } catch {
    return json({ ok: false, reason: "store_unavailable" }, 503);
  }
}
