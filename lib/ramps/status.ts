/**
 * MONEYGRAM RAMPS — status vocabularies.
 *
 * Three different vocabularies describe the same transaction:
 *   1. Ramps API status (GET /v1/transactions/{id}/status): lowercase, e.g.
 *      validated, committed, funds_received, completed, paid_out, refunded.
 *      This is the only vocabulary Loadit acts on.
 *   2. Webhook status, Stellar payload: SEP-24 style (pending_anchor,
 *      pending_user_transfer_complete, completed, refunded…). Stellar payloads
 *      never carry a `network` field.
 *   3. Webhook status, every other network: uppercase MoneyGram statuses
 *      (UNFUNDED, SENT, AVAILABLE, IN TRANSIT, RECEIVED, DELIVERED, PROCESSING,
 *      REJECTED, REFUNDED, CLOSED), discriminated by `network`.
 *
 * A webhook is only ever a prompt to reconcile with status?sync=true; nothing
 * moves money off the webhook value. Unknown values mean "poll".
 */

export type RampsKind = "cash-in" | "cash-out";

/** Ramps API statuses we know. Anything else is still displayed verbatim. */
export const RAMPS_API_STATUSES = [
  "created",
  "validated",
  "pending_kyc",
  "pending_commit",
  "committed",
  "awaiting_funds",
  "funds_received",
  "completed",
  "paid_out",
  "quote_expired",
  "failed",
  "refund_requested",
  "refund_mgi_pending",
  "refund_mgi_success",
  "refunded",
  "refund_failed",
] as const;

export type RampsApiStatus = (typeof RAMPS_API_STATUSES)[number];

/**
 * Polling stop rule from the docs:
 *   cash-in: stop at completed | failed | quote_expired
 *   cash-out: stop at paid_out | failed | quote_expired | refunded | refund_failed
 *             (never at funds_received; "completed" = cash ready, keep polling to paid_out)
 */
export function isTerminalRampsStatus(status: string, kind: RampsKind): boolean {
  const s = status.toLowerCase();
  if (s === "failed" || s === "quote_expired") return true;
  if (kind === "cash-in") return s === "completed";
  return s === "paid_out" || s === "refunded" || s === "refund_failed";
}

/** True when a cash-in has settled: USDC delivered to the wallet. */
export function isSettledCashIn(status: string): boolean {
  return status.toLowerCase() === "completed";
}

export type StatusTone = "neutral" | "good" | "warn" | "bad";

export interface StatusView {
  title: string;
  detail: string;
  tone: StatusTone;
  /** 1..4 for the four-step progress rail in the wallet UI. */
  step: number;
}

/** Plain-language view of a Ramps API status for the person holding the phone. No partner names. */
export function describeRampsStatus(status: string, kind: RampsKind): StatusView {
  const s = status.toLowerCase();
  const dep = kind === "cash-in";
  switch (s) {
    case "created":
    case "validated":
    case "pending_kyc":
    case "pending_commit":
      return { title: "Finishing setup", detail: "The cash network is confirming your details. Keep the window open until it shows a reference.", tone: "neutral", step: 1 };
    case "committed":
      return dep
        ? { title: "Pay cash at the counter", detail: "Take the confirmation code to a participating location and hand over the cash. USDC arrives in this wallet once the network confirms the payment.", tone: "warn", step: 2 }
        : { title: "Reserved", detail: "Your cash-out is reserved. Sending the USDC from this wallet locks it in.", tone: "warn", step: 2 };
    case "awaiting_funds":
      return { title: "Waiting for your USDC", detail: "Send the USDC from this wallet when the cash network asks. If you already sent it, the network is confirming it on the Stellar network (this can take a few minutes).", tone: "warn", step: 2 };
    case "funds_received":
      return dep
        ? { title: "Cash received", detail: "The counter confirmed your payment. USDC is on its way to this wallet.", tone: "neutral", step: 3 }
        : { title: "USDC received", detail: "The cash network received your USDC and is preparing the cash. Pickup opens shortly.", tone: "neutral", step: 3 };
    case "completed":
      return dep
        ? { title: "Completed", detail: "USDC is in your wallet.", tone: "good", step: 4 }
        : { title: "Cash is ready for pickup", detail: "Show your reference number at the counter to collect your cash.", tone: "good", step: 3 };
    case "paid_out":
      return { title: "Completed", detail: "Cash collected.", tone: "good", step: 4 };
    case "quote_expired":
      return { title: "Expired", detail: "This request timed out before it was funded. Start a new one.", tone: "bad", step: 4 };
    case "failed":
      return { title: "Could not complete", detail: "The cash network reported a problem with this transaction.", tone: "bad", step: 4 };
    case "refund_requested":
    case "refund_mgi_pending":
    case "refund_mgi_success":
      return { title: "Refund in progress", detail: "The cash network is returning your USDC.", tone: "warn", step: 4 };
    case "refunded":
      return { title: "Refunded", detail: "The cash network returned the USDC to this wallet.", tone: "warn", step: 4 };
    case "refund_failed":
      return { title: "Refund failed", detail: "The cash network could not complete the refund. Contact support with your reference number.", tone: "bad", step: 4 };
    default:
      return { title: status.replace(/_/g, " ") || "Pending", detail: "Waiting for the cash network.", tone: "neutral", step: 1 };
  }
}

/* ------------------------------------------------------------------ webhooks */

export type WebhookPayloadFamily = "stellar" | "multichain";

/** What a webhook status suggests happened. Always confirm via status?sync=true. */
export type WebhookHint = "in_progress" | "ready_for_pickup" | "completed" | "refunded" | "failed" | "poll";

export interface WebhookTransaction {
  /** MoneyGram transaction id = mgiTransactionId from onTransactionCreated. */
  id: string;
  kind: "deposit" | "withdrawal" | string;
  status: string;
  sub_statuses?: string[];
  network?: string;
  transaction_id?: string;
  stellar_transaction_id?: string;
  external_transaction_id?: string;
  amount_in?: string;
  amount_in_asset?: string;
  amount_out?: string;
  amount_out_asset?: string;
  amount_fee?: string;
  amount_fee_asset?: string;
  from?: string;
  to?: string;
  updated_at?: string;
  completed_at?: string;
  [k: string]: unknown;
}

/** Stellar payloads never carry `network`; every other network always does. */
export function webhookPayloadFamily(tx: Pick<WebhookTransaction, "network">): WebhookPayloadFamily {
  return typeof tx.network === "string" && tx.network.trim() ? "multichain" : "stellar";
}

const STELLAR_HINTS: Record<string, WebhookHint> = {
  incomplete: "in_progress",
  pending_user_transfer_start: "in_progress",
  pending_user_transfer_complete: "ready_for_pickup",
  pending_external: "in_progress",
  pending_anchor: "in_progress",
  pending_stellar: "in_progress",
  pending_trust: "in_progress",
  pending_user: "in_progress",
  completed: "completed",
  refunded: "refunded",
  expired: "failed",
  error: "failed",
  no_market: "failed",
  too_small: "failed",
  too_large: "failed",
};

const MULTICHAIN_HINTS: Record<string, WebhookHint> = {
  UNFUNDED: "in_progress",
  SENT: "in_progress",
  AVAILABLE: "ready_for_pickup",
  "IN TRANSIT": "in_progress",
  RECEIVED: "completed",
  DELIVERED: "completed",
  PROCESSING: "in_progress",
  REJECTED: "failed",
  REFUNDED: "refunded",
  CLOSED: "failed",
};

/**
 * Interpret a webhook status. Multichain statuses are matched exactly
 * (uppercase, "IN TRANSIT" has a space). When MoneyGram cannot look up its own
 * status it falls back to a lowercase SEP-24 value even on multichain
 * payloads, so the Stellar table is consulted second. Unknown → poll.
 */
export function interpretWebhookStatus(tx: Pick<WebhookTransaction, "status" | "network">): { family: WebhookPayloadFamily; hint: WebhookHint } {
  const family = webhookPayloadFamily(tx);
  const raw = String(tx.status ?? "").trim();
  if (family === "multichain") {
    const exact = MULTICHAIN_HINTS[raw];
    if (exact) return { family, hint: exact };
    const sep = STELLAR_HINTS[raw.toLowerCase()];
    return { family, hint: sep ?? "poll" };
  }
  const hint = STELLAR_HINTS[raw.toLowerCase()];
  return { family, hint: hint ?? "poll" };
}

/** Dedupe key per the docs: id + status + sub_statuses (order-insensitive). */
export function webhookDedupeKey(tx: Pick<WebhookTransaction, "id" | "status" | "sub_statuses">): string {
  const subs = Array.isArray(tx.sub_statuses) ? [...tx.sub_statuses].map(String).sort() : [];
  return `${tx.id}|${String(tx.status ?? "")}|${subs.join(",")}`;
}

/** Map the webhook `kind` to the Ramps flow name. */
export function kindFromWebhook(kind: string | undefined): RampsKind | null {
  if (kind === "deposit") return "cash-in";
  if (kind === "withdrawal") return "cash-out";
  return null;
}
