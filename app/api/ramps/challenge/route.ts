import { StrKey } from "@stellar/stellar-sdk";
import { limit } from "@/lib/ratelimit";
import { rampsEnv, RAMPS_HOSTS } from "@/lib/ramps/config";
import { buildOwnershipChallenge, ownershipConfigured, CHALLENGE_TTL_SECONDS } from "@/lib/ramps/ownership";
import { json, readJson } from "@/lib/ramps/routeHelpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Wallet ownership challenge (step 1 of 2).
 *
 *   POST { account: "G…" } → { ok, transaction (XDR), network_passphrase, expires_in }
 *
 * Loadit builds and signs the challenge locally (no anchor round trip); the
 * wallet signs it with the user's key and posts it to ./verify. The
 * transaction has sequence 0 and can never be submitted to the network.
 */
export async function POST(req: Request) {
  const limited = limit(req, "ramps-challenge", 30);
  if (limited) return limited;

  if (!ownershipConfigured()) {
    return json({ ok: false, reason: "not_configured", message: "Wallet verification is not configured on this server." }, 503);
  }

  const body = await readJson<{ account?: unknown }>(req);
  const account = typeof body?.account === "string" ? body.account.trim() : "";
  if (!StrKey.isValidEd25519PublicKey(account)) return json({ ok: false, reason: "invalid_account" }, 422);

  const network = RAMPS_HOSTS[rampsEnv()].network;
  try {
    const ch = buildOwnershipChallenge(account, { network });
    return json({ ok: true, ...ch, network, expires_in: CHALLENGE_TTL_SECONDS });
  } catch {
    return json({ ok: false, reason: "challenge_failed" }, 500);
  }
}
