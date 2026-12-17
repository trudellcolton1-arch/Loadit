/**
 * Shared pieces for the /api/ramps/* route handlers: JSON replies with
 * no-store, the "not configured" 503, typed upstream error mapping, and the
 * ownership-proof requirement. Nothing here logs or returns a key or token.
 */
import { NextResponse } from "next/server";
import { RampsApiError } from "./client";
import { rampsConfig, type RampsConfig } from "./config";
import { proofFromRequest, verifyOwnershipProof, type ProofCheck } from "./ownership";
import type { RampsTransactionRecord } from "./store";

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** Resolve config or build the 503 reply. */
export function requireRampsConfig(): { ok: true; cfg: Extract<RampsConfig, { ok: true }> } | { ok: false; res: NextResponse } {
  const cfg = rampsConfig();
  if (!cfg.ok) {
    return {
      ok: false,
      res: json(
        {
          ok: false,
          reason: cfg.reason,
          configured: false,
          message:
            cfg.reason === "not_configured"
              ? "Cash in and cash out are not available on this environment yet."
              : cfg.message,
        },
        503
      ),
    };
  }
  return { ok: true, cfg };
}

/** Require a valid ownership proof; returns the proven account or a 401/503 reply. */
export function requireProof(req: Request, body?: { proof?: unknown } | null): { ok: true; proof: Extract<ProofCheck, { ok: true }> } | { ok: false; res: NextResponse } {
  const check = verifyOwnershipProof(proofFromRequest(req, body));
  if (!check.ok) {
    if (check.reason === "not_configured") {
      return { ok: false, res: json({ ok: false, reason: "not_configured", message: "Wallet verification is not configured on this server." }, 503) };
    }
    return { ok: false, res: json({ ok: false, reason: check.reason, message: "Prove wallet ownership first (challenge + verify)." }, 401) };
  }
  return { ok: true, proof: check };
}

/** Map a client failure to a route reply without leaking anything upstream said beyond a scrubbed hint. */
export function rampsErrorResponse(e: unknown): NextResponse {
  if (e instanceof RampsApiError) {
    switch (e.code) {
      case "not_configured":
        return json({ ok: false, reason: "not_configured", configured: false }, 503);
      case "not_found":
        return json({ ok: false, reason: "not_found" }, 404);
      case "bad_request":
        return json({ ok: false, reason: "rejected", message: e.message }, 502);
      case "unauthorized":
      case "forbidden":
        // Our key was refused: a deployment problem, not the caller's. Say so without echoing anything.
        return json({ ok: false, reason: "upstream_auth", message: "The cash network refused this server's credentials." }, 502);
      case "rate_limited":
        return json({ ok: false, reason: "upstream_rate_limited" }, 503);
      case "timeout":
        return json({ ok: false, reason: "upstream_timeout" }, 504);
      default:
        return json({ ok: false, reason: "upstream_unavailable" }, 502);
    }
  }
  return json({ ok: false, reason: "upstream_unavailable" }, 502);
}

export async function readJson<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/** Wallet-facing shape of a stored record (no wallet address, no raw ids beyond ours). */
export function publicRecord(r: RampsTransactionRecord) {
  return {
    id: r.rampsTxId,
    kind: r.kind,
    status: r.status,
    referenceNumber: r.referenceNumber,
    amount: r.amount,
    env: r.env,
    confirmation: r.loaditConfirmation,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    lastStatusAt: r.lastStatusAt,
  };
}

