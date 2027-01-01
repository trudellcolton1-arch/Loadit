import { limit } from "@/lib/ratelimit";
import { createRampsClient, RampsApiError } from "@/lib/ramps/client";
import { json, rampsErrorResponse, requireProof, requireRampsConfig } from "@/lib/ramps/routeHelpers";
import { defaultRampsStore, type RampsTransactionRecord } from "@/lib/ramps/store";
import { describeRampsStatus, isTerminalRampsStatus, type RampsKind } from "@/lib/ramps/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Authoritative status of one Ramps transaction, for the wallet that owns it.
 *
 *   GET ?id=<ramps tx id>   (x-ramps-proof header)
 *     → { ok, transaction: { id, kind, status, referenceNumber, amount, terminal, view, confirmation, ... } }
 *
 * The server calls GET /v1/transactions/{id}/status?sync=true with the secret
 * key, so the browser never holds a partner credential. A transaction is only
 * returned when it is bound to the caller's proven wallet: either our record
 * says so, or (first sight) the partner's record names that wallet.
 */
const ID = /^[A-Za-z0-9_.:-]{6,128}$/;

export async function GET(req: Request) {
  const limited = limit(req, "ramps-status", 60);
  if (limited) return limited;

  const auth = requireProof(req);
  if (!auth.ok) return auth.res;
  const conf = requireRampsConfig();
  if (!conf.ok) return conf.res;

  const id = (new URL(req.url).searchParams.get("id") || "").trim();
  if (!ID.test(id)) return json({ ok: false, reason: "invalid_id" }, 422);

  const store = defaultRampsStore();
  let rec: RampsTransactionRecord | null = null;
  try {
    rec = await store.getTransaction(id);
  } catch {
    return json({ ok: false, reason: "store_unavailable" }, 503);
  }
  if (rec && rec.walletAddress !== auth.proof.account) return json({ ok: false, reason: "not_found" }, 404);

  let client;
  try {
    client = createRampsClient({ config: conf.cfg });
  } catch (e) {
    return rampsErrorResponse(e);
  }

  try {
    const live = await client.getTransactionStatus(id, { sync: true });
    if (!rec) {
      // First sight of this id: only adopt it when the partner says it belongs to this wallet.
      if (!live.walletAddress || live.walletAddress !== auth.proof.account) return json({ ok: false, reason: "not_found" }, 404);
      const now = new Date().toISOString();
      const kind: RampsKind = live.type === "cash-in" || live.type === "on-ramp" ? "cash-in" : "cash-out";
      rec = {
        rampsTxId: id,
        mgiTxId: live.mgiTransactionId ?? null,
        walletAddress: auth.proof.account,
        kind,
        status: live.status,
        lastStatusAt: now,
        lastWebhookStatus: null,
        lastWebhookAt: null,
        referenceNumber: live.referenceNumber ?? null,
        amount: live.amount !== undefined ? String(live.amount) : null,
        env: conf.cfg.env,
        loaditConfirmation: "none",
        createdAt: live.createdAt ?? now,
        updatedAt: now,
      };
    } else {
      const now = new Date().toISOString();
      rec = {
        ...rec,
        status: live.status,
        lastStatusAt: now,
        referenceNumber: live.referenceNumber ?? rec.referenceNumber,
        mgiTxId: rec.mgiTxId ?? live.mgiTransactionId ?? null,
        amount: rec.amount ?? (live.amount !== undefined ? String(live.amount) : null),
        updatedAt: now,
      };
    }
    try {
      await store.upsertTransaction(rec);
    } catch {
      /* status is still returned; persistence retries on the next poll */
    }
    return json({
      ok: true,
      transaction: {
        id: rec.rampsTxId,
        kind: rec.kind,
        status: rec.status,
        referenceNumber: rec.referenceNumber,
        amount: rec.amount,
        terminal: isTerminalRampsStatus(rec.status, rec.kind),
        view: describeRampsStatus(rec.status, rec.kind),
        confirmation: rec.loaditConfirmation,
        depositAddress: live.depositAddress ?? null,
        depositMemo: live.depositMemo ?? null,
        sendAmount: live.sendAmount ?? null,
        depositSubmitted: live.depositSubmitted ?? null,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
      },
    });
  } catch (e) {
    if (e instanceof RampsApiError && e.code === "not_found" && rec) {
      // Partner lost it (or wrong env); still show what we know.
      return json({
        ok: true,
        stale: true,
        transaction: {
          id: rec.rampsTxId,
          kind: rec.kind,
          status: rec.status,
          referenceNumber: rec.referenceNumber,
          amount: rec.amount,
          terminal: isTerminalRampsStatus(rec.status, rec.kind),
          view: describeRampsStatus(rec.status, rec.kind),
          confirmation: rec.loaditConfirmation,
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
        },
      });
    }
    return rampsErrorResponse(e);
  }
}
