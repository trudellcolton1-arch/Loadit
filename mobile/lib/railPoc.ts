/**
 * Shared copy + helpers for the owner-only Rail POC.
 *
 * Honesty: patent pending (never "patented"). Certification is complete
 * (5/5); consumer cash-in is NOT live yet — it launches with the production
 * build. Never imply cert hasn't happened. The cash network's sandbox is a playground.
 */

export const RAIL_FEE_PCT = 0.0075;
export const RAIL_FEE_MIN_USD = 1;

export const CERT_PILL = "CERT COMPLETE 5/5";
export const CERT_LINE =
  "certification complete (5/5) — launching soon, not live yet.";
export const PATENT_PILL = "PATENT PENDING";
export const PLAYGROUND_PILL = "PLAYGROUND";
export const OWNER_PILL = "OWNER";

export function loaditFeeUsd(amountUsd: number): number {
  return Math.round(Math.max(RAIL_FEE_MIN_USD, amountUsd * RAIL_FEE_PCT) * 100) / 100;
}

export const RAIL_STORY = [
  {
    n: "1",
    title: "Intake",
    detail: `Cash or card enters a licensed door. MoneyGram is door one. ${CERT_LINE} This walk uses their playground.`,
  },
  {
    n: "2",
    title: "UVCE × HQ",
    detail: "Universal value conversion, governed by HQ. UVCE sources liquidity venues, forecasts the execution window, normalizes every fee, and hands HQ one settlement-ready object — never taking custody. You watch the exchange live.",
  },
  {
    n: "3",
    title: "Door / router",
    detail: "HQ scores every door on fee, time, liquidity, risk, and certification, then locks a quote on one payment id.",
  },
  {
    n: "4",
    title: "Settle",
    detail: "Crypto lands in a wallet you control. If a pipe dies, self-heal retries under the same payment id — it does not pay twice.",
  },
] as const;

/** Ramps API status (widget + API keys) → one honest line. Sandbox only, never live cash. */
export function playgroundStatusLabel(s?: string): string {
  switch (s) {
    case "created":
    case "validated":
    case "pending_kyc":
    case "pending_commit":
      return "Playground started — finish the steps in the cash network's widget";
    case "committed":
      return "Playground: the network is waiting for test cash at the counter";
    case "awaiting_funds":
      return "Playground: waiting for the test USDC payment";
    case "funds_received":
      return "Playground: the network confirmed the funds; settling";
    case "completed":
      return "Playground complete — test USDC delivered (not live cash)";
    case "paid_out":
      return "Playground complete — test cash collected (not live cash)";
    case "refunded":
      return "Playground: refunded by the sandbox";
    case "quote_expired":
      return "Playground expired — start a fresh run";
    case "failed":
      return "Playground: the sandbox reported a failure";
    default:
      return s ? s.replace(/_/g, " ") : "Checking playground status…";
  }
}

export function walletForAsset(
  asset: string,
  addresses?: {
    solana?: string | null;
    evm?: string | null;
    bitcoin?: string | null;
    usdc?: string | null;
  } | null
): string {
  if (!addresses) return "";
  const a = asset.toUpperCase();
  if (a === "SOL") return addresses.solana || "";
  if (a === "ETH") return addresses.evm || "";
  if (a === "BTC") return addresses.bitcoin || "";
  if (a === "USDC") return addresses.usdc || addresses.solana || addresses.evm || "";
  return "";
}
