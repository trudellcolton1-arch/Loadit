"use client";

/**
 * Browser-side helpers for the cash network's Ramps widget. Talks only to
 * Loadit's own /api/ramps/* routes and loads the partner's SDK bundle from the
 * origin the server names (sandbox vs production is never decided here).
 * No partner credential ever reaches this file: the session token is a
 * per-user, 1-hour JWT and is kept in memory for one widget open.
 */
import type { RampsPublicConfig, RampsMode } from "@/lib/ramps/config";
import type { RampsSignPayload } from "@/lib/ramps/stellarPayment";
import type { StatusView } from "@/lib/ramps/status";

export interface RampsSessionResponse extends RampsPublicConfig {
  ok: true;
  mode: RampsMode;
  sessionId: string;
  sessionToken: string;
  widgetUrl: string;
  walletType: string;
  wallet: { address: string; chain: "stellar"; asset: "USDC"; walletType: "non-custodial" };
}

export interface RampsErrorResponse {
  ok: false;
  reason?: string;
  message?: string;
  configured?: boolean;
}

export interface RampsTxView {
  id: string;
  kind: "cash-in" | "cash-out";
  status: string;
  referenceNumber: string | null;
  amount: string | null;
  terminal: boolean;
  view: StatusView;
  confirmation: "none" | "gated" | "confirmed";
  depositAddress?: string | null;
  depositMemo?: string | null;
  sendAmount?: string | number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RampsTxListItem {
  id: string;
  kind: "cash-in" | "cash-out";
  status: string;
  referenceNumber: string | null;
  amount: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Shape of onTransactionCreated / onComplete records (subset we use). */
export interface RampsTransactionRecord {
  id: string;
  mgiTransactionId?: string;
  type: "cash-in" | "cash-out" | "on-ramp" | "off-ramp" | string;
  status: string;
  amount?: number;
  referenceNumber?: string;
  walletAddress?: string;
}

export interface RampsSdkHandle {
  open(): void;
  close(): void;
  destroy(): void;
}

export interface RampsSdkConfig {
  container: HTMLElement;
  sessionToken: string;
  widgetUrl: string;
  mode?: RampsMode;
  wallet: { address: string; chain: "stellar"; asset: "USDC"; walletType: "non-custodial"; displayName?: string };
  transaction?: { type: "on-ramp" | "off-ramp"; amount?: number; asset?: "USDC" };
  viewTransaction?: { id: string };
  theme?: "dark" | "light";
  onReady?: () => void;
  onSignTransaction?: (tx: RampsSignPayload) => Promise<string>;
  onTransactionCreated?: (tx: RampsTransactionRecord) => void;
  onComplete?: (tx: RampsTransactionRecord) => void;
  onError?: (err: { transactionId?: string; reason: string }) => void;
  onClose?: () => void;
}

declare global {
  interface Window {
    RampsSDK?: { createRamps: (config: RampsSdkConfig) => RampsSdkHandle };
  }
}

const sdkLoads = new Map<string, Promise<void>>();

/** Load the partner SDK from the server-named URL once per page. */
export function loadRampsSdk(sdkUrl: string): Promise<void> {
  if (window.RampsSDK?.createRamps) return Promise.resolve();
  let p = sdkLoads.get(sdkUrl);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = sdkUrl;
      el.async = true;
      el.crossOrigin = "anonymous";
      el.onload = () => (window.RampsSDK?.createRamps ? resolve() : reject(new Error("sdk_missing")));
      el.onerror = () => reject(new Error("sdk_load_failed"));
      document.head.appendChild(el);
    });
    sdkLoads.set(sdkUrl, p);
    p.catch(() => sdkLoads.delete(sdkUrl));
  }
  return p;
}

const PROOF_HEADER = "x-ramps-proof";

async function parse<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({ ok: false, reason: `http_${res.status}` }))) as T;
  return data;
}

export async function fetchChallenge(account: string) {
  const res = await fetch("/api/ramps/challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account }) });
  return parse<{ ok: true; transaction: string; network_passphrase: string } | RampsErrorResponse>(res);
}

export async function verifyChallenge(signedXdr: string) {
  const res = await fetch("/api/ramps/challenge/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: signedXdr }) });
  return parse<{ ok: true; proof: string; account: string; expires_at: string } | RampsErrorResponse>(res);
}

export async function startSession(proof: string, mode: RampsMode) {
  const res = await fetch("/api/ramps/session", { method: "POST", headers: { "Content-Type": "application/json", [PROOF_HEADER]: proof }, body: JSON.stringify({ mode }) });
  return parse<RampsSessionResponse | RampsErrorResponse>(res);
}

export async function registerTransaction(proof: string, tx: RampsTransactionRecord) {
  const res = await fetch("/api/ramps/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", [PROOF_HEADER]: proof },
    body: JSON.stringify({ id: tx.id, mgiTransactionId: tx.mgiTransactionId, type: tx.type, amount: tx.amount, status: tx.status, referenceNumber: tx.referenceNumber }),
  });
  return parse<{ ok: true } | RampsErrorResponse>(res);
}

export async function fetchStatus(proof: string, id: string) {
  const res = await fetch(`/api/ramps/status?id=${encodeURIComponent(id)}`, { headers: { [PROOF_HEADER]: proof }, cache: "no-store" });
  return parse<{ ok: true; stale?: boolean; transaction: RampsTxView } | RampsErrorResponse>(res);
}

export async function fetchTransactions(proof: string) {
  const res = await fetch("/api/ramps/transactions", { headers: { [PROOF_HEADER]: proof }, cache: "no-store" });
  return parse<{ ok: true; transactions: RampsTxListItem[] } | RampsErrorResponse>(res);
}

/** Human message for a failed Loadit API reply, without partner names or raw codes. */
export function rampsErrorMessage(r: RampsErrorResponse): string {
  switch (r.reason) {
    case "not_configured":
      return r.message || "Cash in and cash out are not available on this environment yet.";
    case "rate_limited":
      return "Too many attempts. Wait a minute and try again.";
    case "upstream_auth":
      return "The cash network refused this server's credentials. Try again later.";
    case "upstream_timeout":
    case "upstream_unavailable":
    case "upstream_rate_limited":
      return "The cash network is not reachable right now. Try again in a minute.";
    case "missing_proof":
    case "invalid_proof":
    case "expired_proof":
      return "Wallet verification expired. Unlock again and retry.";
    case "not_found":
      return "That transaction is not linked to this wallet.";
    default:
      return r.message || "That did not work. Try again.";
  }
}
