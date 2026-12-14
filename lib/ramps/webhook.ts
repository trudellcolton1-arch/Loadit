/**
 * MONEYGRAM RAMPS — webhook signature verification + body parsing.
 *
 * Every notification is an HTTPS POST with
 *   Content-Type: application/json
 *   Signature: t=<unix seconds>,s=<base64 Ed25519 signature>
 * signed over the UTF-8 plaintext  "{t}.{webhook_host}.{raw_body}"
 * with MoneyGram's per-environment Ed25519 key (a Stellar G… strkey).
 *
 * Rules implemented from the docs:
 *   - split the header on commas, then each component on its FIRST "=" (the
 *     base64 signature itself contains "=" padding);
 *   - the host is the registered webhook host only: no scheme, path, or port;
 *   - verify against the raw body bytes before any JSON parsing;
 *   - freshness: reject t more than 5 min in the future or older than 65 min
 *     (retries replay the original t for ~1 hour, so the window must be ≥60).
 *   - this is NOT the RSA scheme described on MoneyGram's other security pages.
 */
import { Keypair } from "@stellar/stellar-sdk";
import type { WebhookTransaction } from "./status";

export const WEBHOOK_MAX_AGE_MS = 65 * 60 * 1000;
export const WEBHOOK_MAX_SKEW_MS = 5 * 60 * 1000;

export interface ParsedSignature {
  t: string;
  s: string;
}

/** "t=1787932754,s=abc==" → { t, s }. Null when either component is missing. */
export function parseSignatureHeader(header: string | null | undefined): ParsedSignature | null {
  if (!header || typeof header !== "string") return null;
  const parts: Record<string, string> = {};
  for (const piece of header.split(",")) {
    const i = piece.indexOf("=");
    if (i <= 0) continue;
    const k = piece.slice(0, i).trim();
    const v = piece.slice(i + 1).trim();
    if (k && v && !(k in parts)) parts[k] = v;
  }
  if (!parts.t || !parts.s) return null;
  if (!/^\d{1,12}$/.test(parts.t)) return null;
  return { t: parts.t, s: parts.s };
}

/** Exactly the bytes MoneyGram signs. */
export function webhookPlaintext(t: string, host: string, rawBody: string): string {
  return `${t}.${host}.${rawBody}`;
}

export type WebhookVerifyFailure =
  | "missing_signature"
  | "bad_header"
  | "bad_signature"
  | "stale"
  | "future"
  | "bad_public_key";

export type WebhookVerifyResult =
  | { ok: true; t: number; ageMs: number }
  | { ok: false; reason: WebhookVerifyFailure };

export interface VerifyWebhookInput {
  /** The Signature header verbatim. */
  signatureHeader: string | null | undefined;
  /** Body exactly as received (await req.text()), before any parsing. */
  rawBody: string;
  /** Registered webhook host, e.g. "loadit.net". */
  host: string;
  /** MoneyGram's Ed25519 public key for the environment (G… strkey). */
  publicKey: string;
  /** Injectable clock for tests (ms since epoch). */
  nowMs?: number;
}

export function verifyWebhookSignature(input: VerifyWebhookInput): WebhookVerifyResult {
  const parsed = parseSignatureHeader(input.signatureHeader);
  if (!input.signatureHeader) return { ok: false, reason: "missing_signature" };
  if (!parsed) return { ok: false, reason: "bad_header" };

  let kp: Keypair;
  try {
    kp = Keypair.fromPublicKey(input.publicKey);
  } catch {
    return { ok: false, reason: "bad_public_key" };
  }

  let sig: Buffer;
  try {
    sig = Buffer.from(parsed.s, "base64");
  } catch {
    return { ok: false, reason: "bad_signature" };
  }
  if (sig.length !== 64) return { ok: false, reason: "bad_signature" };

  const plaintext = Buffer.from(webhookPlaintext(parsed.t, input.host, input.rawBody), "utf8");
  let verified = false;
  try {
    verified = kp.verify(plaintext, sig);
  } catch {
    verified = false;
  }
  if (!verified) return { ok: false, reason: "bad_signature" };

  const t = Number(parsed.t);
  const now = input.nowMs ?? Date.now();
  const ageMs = now - t * 1000;
  if (!Number.isFinite(ageMs)) return { ok: false, reason: "bad_header" };
  if (ageMs < -WEBHOOK_MAX_SKEW_MS) return { ok: false, reason: "future" };
  if (ageMs > WEBHOOK_MAX_AGE_MS) return { ok: false, reason: "stale" };
  return { ok: true, t, ageMs };
}

/**
 * Test/tooling helper: sign a body the way MoneyGram does. Needs the signer's
 * secret, so it is only ever used with a keypair generated in a test.
 */
export function signWebhook(secret: string, t: string | number, host: string, rawBody: string): string {
  const kp = Keypair.fromSecret(secret);
  const s = kp.sign(Buffer.from(webhookPlaintext(String(t), host, rawBody), "utf8")).toString("base64");
  return `t=${t},s=${s}`;
}

export type WebhookBodyResult = { ok: true; transaction: WebhookTransaction } | { ok: false; reason: "invalid_json" | "missing_transaction" | "missing_fields" };

/**
 * Parse the body AFTER the signature passed. Required fields differ by
 * network; Stellar payloads have no `network`, so only id/kind/status are
 * mandatory. Everything else is optional and copied through.
 */
export function parseWebhookBody(rawBody: string): WebhookBodyResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "missing_transaction" };
  const tx = (parsed as { transaction?: unknown }).transaction;
  if (!tx || typeof tx !== "object") return { ok: false, reason: "missing_transaction" };
  const o = tx as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  const kind = typeof o.kind === "string" ? o.kind.trim() : "";
  const status = typeof o.status === "string" ? o.status.trim() : "";
  if (!id || !kind || !status) return { ok: false, reason: "missing_fields" };
  const sub = Array.isArray(o.sub_statuses) ? o.sub_statuses.filter((x): x is string => typeof x === "string") : undefined;
  return {
    ok: true,
    transaction: { ...o, id, kind, status, ...(sub ? { sub_statuses: sub } : {}) } as WebhookTransaction,
  };
}
