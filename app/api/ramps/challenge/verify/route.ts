import { limit } from "@/lib/ratelimit";
import { rampsEnv, RAMPS_HOSTS } from "@/lib/ramps/config";
import { issueOwnershipProof, ownershipConfigured, verifyOwnershipChallenge, PROOF_TTL_SECONDS } from "@/lib/ramps/ownership";
import { json, readJson } from "@/lib/ramps/routeHelpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Wallet ownership challenge (step 2 of 2).
 *
 *   POST { transaction: "<user-signed XDR>" } → { ok, proof, account, expires_at }
 *
 * The proof is an HMAC token bound to the G-address that signed. It is what
 * /api/ramps/session and /api/ramps/status require, and it is the only place
 * the walletAddress for a MoneyGram session can come from.
 */
export async function POST(req: Request) {
  const limited = limit(req, "ramps-challenge-verify", 30);
  if (limited) return limited;

  if (!ownershipConfigured()) {
    return json({ ok: false, reason: "not_configured", message: "Wallet verification is not configured on this server." }, 503);
  }

  const body = await readJson<{ transaction?: unknown }>(req);
  const xdr = typeof body?.transaction === "string" ? body.transaction.trim() : "";
  if (!xdr) return json({ ok: false, reason: "missing_transaction" }, 422);

  const network = RAMPS_HOSTS[rampsEnv()].network;
  const verified = verifyOwnershipChallenge(xdr, { network });
  if (!verified.ok) {
    const status = verified.reason === "not_configured" ? 503 : verified.reason === "expired" ? 410 : 422;
    return json({ ok: false, reason: verified.reason }, status);
  }

  const { proof, expiresAt } = issueOwnershipProof(verified.account, network);
  return json({ ok: true, proof, account: verified.account, network, expires_at: new Date(expiresAt).toISOString(), expires_in: PROOF_TTL_SECONDS });
}
