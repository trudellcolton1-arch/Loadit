import { limit } from "@/lib/ratelimit";
import { createRampsClient } from "@/lib/ramps/client";
import { rampsPublicConfig, widgetUrlForMode, type RampsMode } from "@/lib/ramps/config";
import { json, rampsErrorResponse, readJson, requireProof, requireRampsConfig } from "@/lib/ramps/routeHelpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Start a cash-in / cash-out session with the cash network's Ramps API.
 *
 *   POST { proof?, mode?: "on-ramp" | "off-ramp" }   (proof may also be sent as x-ramps-proof)
 *     → { ok, mode, sessionId, sessionToken, widgetUrl, sdkUrl, widgetOrigin, network, env,
 *         wallet: { address, chain, asset, walletType }, usdcIssuer, horizon, passphrase }
 *
 * The walletAddress sent to the partner is ALWAYS the account the proof was
 * issued for; the client cannot pass a different one. The same G-address is
 * used on every session for that wallet, which is what lets it reopen and
 * read status of past transactions. The session token has a 1h TTL and is
 * never stored server-side.
 *
 * Not configured (no MONEYGRAM_RAMPS_SECRET_KEY) → 503 JSON, never a crash.
 */
export async function POST(req: Request) {
  const limited = limit(req, "ramps-session", 10);
  if (limited) return limited;

  const body = await readJson<{ proof?: unknown; mode?: unknown }>(req);
  const auth = requireProof(req, body);
  if (!auth.ok) return auth.res;

  const conf = requireRampsConfig();
  if (!conf.ok) return conf.res;
  const cfg = conf.cfg;

  const mode: RampsMode = body?.mode === "on-ramp" ? "on-ramp" : body?.mode === "view" ? "view" : "off-ramp";

  let client;
  try {
    client = createRampsClient({ config: cfg });
  } catch (e) {
    return rampsErrorResponse(e);
  }

  try {
    const session = await client.createSession({ walletAddress: auth.proof.account, chain: "stellar" });
    return json({
      ok: true,
      mode,
      sessionId: session.sessionId,
      sessionToken: session.sessionToken,
      widgetUrl: widgetUrlForMode(session.widgetUrl, mode),
      walletType: session.walletType,
      wallet: { address: auth.proof.account, chain: "stellar", asset: "USDC", walletType: "non-custodial" },
      ...rampsPublicConfig(cfg),
    });
  } catch (e) {
    return rampsErrorResponse(e);
  }
}
