import { NextResponse } from "next/server";
import { limit } from "@/lib/ratelimit";
import {
  mgSandboxConfigured,
  startSandboxDeposit,
  sandboxDepositStatus,
  latestSandboxReport,
} from "@/lib/moneygramSandbox";
import { authorizeStatusRead, isQueryFlagEnabled } from "@/lib/practiceStatusAuth";
import { authorizeRailOwner } from "@/lib/rail/ownerGate";
import { rampsPracticeState, startRampsPracticeSession, rampsPracticeStatus, registerRampsPracticeTx, signRampsPracticeCashOut } from "@/lib/ramps/practice";
import { RampsApiError } from "@/lib/ramps/client";
import { CashOutPayloadError } from "@/lib/ramps/stellarPayment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MONEYGRAM PLAYGROUND — testnet SEP-24, owner-gated on POST.
 *
 * POST { amountUsd } → starts a real SEP-24 interactive deposit at MoneyGram's
 * TESTNET anchor. Requires the rail owner's Hylaq bearer token (same gate as
 * /api/rail). Everyone else gets 401/403 — this is not a public cash console.
 * GET ?id=<sep24 id> → live transaction status from the anchor.
 *
 * RAMPS (widget + API keys, sandbox cluster only — refuses MONEYGRAM_RAMPS_ENV=production):
 * POST { ramps: true, mode?: "on-ramp"|"off-ramp" } → sandbox session for the practice
 *   wallet (sessionToken, widgetUrl, sdkUrl, widgetOrigin) for the Expo WebView.
 * POST { ramps: true, register: { id, mgiTransactionId, type, amount } } → persist ids.
 * POST { ramps: true, sign: <RAMPS_SIGN_TRANSACTION payload> } → testnet USDC payment
 *   signed by the practice wallet; returns { txHash, walletAddress }.
 * GET ?ramps=1&id=<ramps tx id> → authoritative status (sync=true).
 * GET ?latest=1 → read-only snapshot of the latest practice run for Gunna
 *   (secret-gated). Does not start a new MoneyGram transaction unless
 *   start=1 is passed (default false).
 *
 * Test network, test USDC, no real money — the lib refuses to run against
 * the public network, so this endpoint cannot be pointed at production.
 *
 * Gunna (curl):
 *   curl -sS -H "Authorization: Bearer $GUNNA_LOADIT_STATUS_SECRET" \
 *     "https://loadit.net/api/practice/moneygram?latest=1"
 */

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Cache-Control": "no-store",
};

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: CORS_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

function parseAmountUsd(raw: string | null): number | null {
  if (raw === null || raw === "") return 20;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 10_000) return null;
  return n;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const latest = isQueryFlagEnabled(searchParams, "latest");
  const start = isQueryFlagEnabled(searchParams, "start");

  if (latest || start) {
    const limited = limit(req, start ? "practice-mg" : "practice-mg-latest", start ? 10 : 30);
    if (limited) return limited;

    const auth = authorizeStatusRead(req);
    if (!auth.ok) {
      const message =
        auth.reason === "gate_unconfigured"
          ? "Set GUNNA_LOADIT_STATUS_SECRET or PRACTICE_KEY to enable this read."
          : "Provide the status secret as Authorization: Bearer, x-gunna-secret, or ?key=.";
      return json({ ok: false, reason: auth.reason, message }, auth.status);
    }

    if (start) {
      const amountUsd = parseAmountUsd(searchParams.get("amountUsd"));
      if (amountUsd === null) {
        return json({ ok: false, reason: "invalid_params", message: "amountUsd must be between 1 and 10000." }, 422);
      }
    }

    try {
      const report = await latestSandboxReport({
        start,
        amountUsd: start ? parseAmountUsd(searchParams.get("amountUsd")) ?? 20 : undefined,
      });
      const status =
        report.reason === "not_configured"
          ? 503
          : report.reason === "public_network"
            ? 403
            : report.reason === "anchor_unavailable"
              ? 502
              : 200;
      return json(report, status);
    } catch {
      return json(
        { ok: false, empty: true, reason: "anchor_unavailable", message: "MoneyGram's testnet anchor was unavailable." },
        502
      );
    }
  }

  const id = (searchParams.get("id") || "").trim();
  if (!id) {
    const ramps = rampsPracticeState();
    return json({ configured: mgSandboxConfigured(), mode: "sandbox", ramps: { configured: ramps.configured, env: ramps.env, reason: ramps.reason ?? null } });
  }
  const limited = limit(req, "practice-mg-status", 30);
  if (limited) return limited;
  if (isQueryFlagEnabled(searchParams, "ramps")) {
    try {
      return json({ ok: true, ...(await rampsPracticeStatus(id)) });
    } catch (e) {
      return rampsPracticeError(e);
    }
  }
  try {
    const s = await sandboxDepositStatus(id);
    return s
      ? json({ ok: true, mode: "sandbox", ...s })
      : json({ ok: false, reason: "not_found" }, 404);
  } catch {
    return json({ ok: false, reason: "anchor_unavailable" }, 502);
  }
}

export async function POST(req: Request) {
  const auth = await authorizeRailOwner(req);
  if (!auth.ok) {
    return json({ ok: false, reason: auth.reason, mode: "sandbox" }, auth.status);
  }

  const limited = limit(req, "practice-mg", 10);
  if (limited) return limited;

  let body: { amountUsd?: number; ramps?: boolean; mode?: string; register?: Record<string, unknown>; sign?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, reason: "bad_request" }, 400);
  }

  if (body.ramps) {
    try {
      if (body.sign && typeof body.sign === "object") {
        const p = body.sign as { to?: unknown; amount?: unknown };
        if (typeof p.to !== "string" || (typeof p.amount !== "string" && typeof p.amount !== "number")) return json({ ok: false, reason: "invalid_params" }, 422);
        return json({ ok: true, mode: "sandbox", ...(await signRampsPracticeCashOut(body.sign as unknown as Parameters<typeof signRampsPracticeCashOut>[0])) });
      }
      if (body.register && typeof body.register === "object") {
        const r = body.register as { id?: unknown; mgiTransactionId?: unknown; type?: unknown; amount?: unknown; status?: unknown };
        if (typeof r.id !== "string" || typeof r.type !== "string") return json({ ok: false, reason: "invalid_params" }, 422);
        const reg = await registerRampsPracticeTx({ id: r.id, mgiTransactionId: typeof r.mgiTransactionId === "string" ? r.mgiTransactionId : null, type: r.type, amount: typeof r.amount === "number" || typeof r.amount === "string" ? r.amount : null, status: typeof r.status === "string" ? r.status : null });
        return json({ ok: true, mode: "sandbox", ...reg });
      }
      const mode = body.mode === "off-ramp" ? "off-ramp" : "on-ramp";
      return json({ ok: true, ...(await startRampsPracticeSession(mode)) });
    } catch (e) {
      return rampsPracticeError(e);
    }
  }

  if (!mgSandboxConfigured()) {
    return json({ ok: false, reason: "not_configured" }, 503);
  }
  const amountUsd = Number(body.amountUsd);
  if (!Number.isFinite(amountUsd) || amountUsd < 1 || amountUsd > 10_000) {
    return json({ ok: false, reason: "invalid_params" }, 422);
  }

  try {
    const dep = await startSandboxDeposit(amountUsd);
    return json({ ok: true, mode: "sandbox", ...dep });
  } catch {
    return json({ ok: false, reason: "anchor_unavailable" }, 502);
  }
}

/** Map practice-path failures to honest, secret-free replies. */
function rampsPracticeError(e: unknown) {
  const msg = e instanceof Error ? e.message : "";
  if (msg === "production_env") return json({ ok: false, reason: "production_env", message: "Refusing: the practice path runs against the sandbox cluster only." }, 403);
  if (msg === "not_configured") return json({ ok: false, reason: "not_configured", message: "MONEYGRAM_RAMPS_SECRET_KEY (sandbox) is not configured." }, 503);
  if (msg === "no_practice_wallet") return json({ ok: false, reason: "not_configured", message: "MG_TEST_STELLAR_SECRET (testnet practice wallet) is not configured." }, 503);
  if (msg === "mainnet_refused") return json({ ok: false, reason: "mainnet_refused" }, 403);
  if (msg === "not_found") return json({ ok: false, reason: "not_found" }, 404);
  if (e instanceof CashOutPayloadError) return json({ ok: false, reason: e.code, message: e.message }, 422);
  if (e instanceof RampsApiError) {
    if (e.code === "not_found") return json({ ok: false, reason: "not_found" }, 404);
    if (e.code === "not_configured") return json({ ok: false, reason: "not_configured" }, 503);
    return json({ ok: false, reason: "ramps_unavailable", code: e.code }, 502);
  }
  if (msg.startsWith("submit_failed")) return json({ ok: false, reason: "submit_failed", message: msg }, 502);
  return json({ ok: false, reason: "ramps_unavailable" }, 502);
}
