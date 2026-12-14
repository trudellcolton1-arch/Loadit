import { NextResponse } from "next/server";
import { processRampsWebhook } from "@/lib/ramps/webhookHandler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MoneyGram Ramps status webhook.
 *
 * Register in the partner portal (Settings → Integration) as exactly
 *   https://loadit.net/api/webhooks/moneygram-ramps
 * FQDN Loadit owns, HTTPS on 443, no query string. The signature is computed
 * over "{t}.loadit.net.{raw body}" — host only, so MONEYGRAM_RAMPS_WEBHOOK_HOST
 * must stay "loadit.net" unless the registered URL changes.
 *
 * The body is read with req.text() and verified BEFORE any JSON parsing.
 * Replies: 200 once the event is stored (also for duplicates), 401 on a bad
 * or stale signature, 400 on a body that is not a transaction, 503 when the
 * store is unavailable (so MoneyGram redelivers) or the integration is not
 * configured. Nothing from the request is logged except failure codes.
 */
export async function POST(req: Request) {
  const rawBody = await req.text();
  const result = await processRampsWebhook({ signatureHeader: req.headers.get("signature"), rawBody });
  return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}

/** Reachability probe only (some portals GET the URL on save). Reveals nothing. */
export async function GET() {
  return NextResponse.json({ ok: true, method: "POST" }, { headers: { "Cache-Control": "no-store" } });
}
