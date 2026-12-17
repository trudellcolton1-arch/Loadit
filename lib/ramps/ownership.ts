/**
 * MONEYGRAM RAMPS — wallet ownership proof (replaces SEP-10 for the widget path).
 *
 * MoneyGram does not verify that the walletAddress Loadit sends belongs to the
 * caller; a session for G-X funds G-X on cash-in. So before Loadit creates a
 * session it makes the wallet prove control of its key:
 *
 *   1. POST /api/ramps/challenge { account }   → a SEP-10 shaped challenge
 *      transaction (sequence 0, never submittable) built and signed LOCALLY by
 *      Loadit's challenge key. No anchor round trip.
 *   2. The browser wallet signs it with the user's key (lib/wallet/stellar.ts
 *      signChallenge — unchanged).
 *   3. POST /api/ramps/challenge/verify { transaction } → Loadit verifies both
 *      signatures and issues a short-lived HMAC proof bound to that G-address.
 *   4. /api/ramps/session and /api/ramps/status require the proof. The proof's
 *      account IS the walletAddress; the client cannot pick a different one.
 *
 * Key: RAMPS_CHALLENGE_SECRET — either a Stellar S… seed or any random string
 * (hashed into a seed). Falls back to STELLAR_SIGNING_SECRET, which already
 * exists in Vercel, so previews work without a new variable. STELLAR_AUTH_SECRET
 * is deliberately NOT reused: in app/api/anchor/verify it is the *test user*
 * account of the SEP-10 self-check, not a server signing key.
 */
import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { Keypair, StrKey, Transaction, WebAuth } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE_BY_NAME, RAMPS_ENV_VARS, type StellarNetworkName } from "./config";

export const CHALLENGE_TTL_SECONDS = 300;
export const PROOF_TTL_SECONDS = 15 * 60;
export const CHALLENGE_HOME_DOMAIN = "loadit.net";

export type ChallengeSecretSource = Record<string, string | undefined>;

function challengeSecretRaw(env: ChallengeSecretSource): string | null {
  const own = (env[RAMPS_ENV_VARS.challengeSecret] || "").trim();
  if (own) return own;
  const fallback = (env.STELLAR_SIGNING_SECRET || "").trim();
  return fallback || null;
}

/** Server keypair that signs challenges. Null = ownership proofs are not configured. */
export function challengeKeypair(env: ChallengeSecretSource = process.env): Keypair | null {
  const raw = challengeSecretRaw(env);
  if (!raw) return null;
  try {
    if (StrKey.isValidEd25519SecretSeed(raw)) return Keypair.fromSecret(raw);
    return Keypair.fromRawEd25519Seed(createHash("sha256").update(`ramps-challenge:${raw}`).digest());
  } catch {
    return null;
  }
}

function proofKey(env: ChallengeSecretSource): Buffer | null {
  const raw = challengeSecretRaw(env);
  if (!raw) return null;
  return createHash("sha256").update(`ramps-proof:${raw}`).digest();
}

export function ownershipConfigured(env: ChallengeSecretSource = process.env): boolean {
  return challengeKeypair(env) !== null;
}

export interface ChallengeOptions {
  network: StellarNetworkName;
  env?: ChallengeSecretSource;
  homeDomain?: string;
  webAuthDomain?: string;
  timeoutSeconds?: number;
}

/** Build a server-signed challenge for `account`. Throws when not configured or the account is invalid. */
export function buildOwnershipChallenge(account: string, opts: ChallengeOptions): { transaction: string; network_passphrase: string } {
  const kp = challengeKeypair(opts.env ?? process.env);
  if (!kp) throw new Error("not_configured");
  if (!StrKey.isValidEd25519PublicKey(account)) throw new Error("invalid_account");
  const passphrase = NETWORK_PASSPHRASE_BY_NAME[opts.network];
  const home = opts.homeDomain ?? CHALLENGE_HOME_DOMAIN;
  const xdr = WebAuth.buildChallengeTx(kp, account, home, opts.timeoutSeconds ?? CHALLENGE_TTL_SECONDS, passphrase, opts.webAuthDomain ?? home);
  return { transaction: xdr, network_passphrase: passphrase };
}

export type VerifyChallengeResult = { ok: true; account: string } | { ok: false; reason: "not_configured" | "invalid_xdr" | "invalid_challenge" | "not_signed_by_account" | "expired" };

/** Verify a user-signed challenge: our signature, their signature, time bounds, account. */
export function verifyOwnershipChallenge(signedXdr: string, opts: ChallengeOptions): VerifyChallengeResult {
  const kp = challengeKeypair(opts.env ?? process.env);
  if (!kp) return { ok: false, reason: "not_configured" };
  const passphrase = NETWORK_PASSPHRASE_BY_NAME[opts.network];
  const home = opts.homeDomain ?? CHALLENGE_HOME_DOMAIN;
  const webAuth = opts.webAuthDomain ?? home;

  let account: string;
  try {
    // readChallengeTx validates structure, server signature, time bounds, home/webauth domains.
    const read = WebAuth.readChallengeTx(signedXdr, kp.publicKey(), passphrase, [home], webAuth);
    account = read.clientAccountID;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/expired|timebounds|time bounds/i.test(msg)) return { ok: false, reason: "expired" };
    try {
      new Transaction(signedXdr, passphrase);
    } catch {
      return { ok: false, reason: "invalid_xdr" };
    }
    return { ok: false, reason: "invalid_challenge" };
  }
  try {
    // The client account must have signed (master key; threshold 1).
    WebAuth.verifyChallengeTxSigners(signedXdr, kp.publicKey(), passphrase, [account], [home], webAuth);
  } catch {
    return { ok: false, reason: "not_signed_by_account" };
  }
  return { ok: true, account };
}

/* ------------------------------------------------------------------ proof token */

export interface ProofPayload {
  /** The proven G-address. */
  sub: string;
  iat: number;
  exp: number;
  /** Stellar network the challenge was built for. */
  net: StellarNetworkName;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Buffer {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

/** Issue a proof for `account`. Opaque to the client; verified only by the server. */
export function issueOwnershipProof(account: string, network: StellarNetworkName, env: ChallengeSecretSource = process.env, nowMs = Date.now()): { proof: string; expiresAt: number } {
  const key = proofKey(env);
  if (!key) throw new Error("not_configured");
  const iat = Math.floor(nowMs / 1000);
  const payload: ProofPayload = { sub: account, iat, exp: iat + PROOF_TTL_SECONDS, net: network };
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const mac = b64url(createHmac("sha256", key).update(body).digest());
  return { proof: `${body}.${mac}`, expiresAt: payload.exp * 1000 };
}

export type ProofCheck = { ok: true; account: string; network: StellarNetworkName; exp: number } | { ok: false; reason: "not_configured" | "missing_proof" | "invalid_proof" | "expired_proof" };

/** Verify a proof. Constant-time MAC compare; tolerates no clock skew on exp. */
export function verifyOwnershipProof(proof: string | null | undefined, env: ChallengeSecretSource = process.env, nowMs = Date.now()): ProofCheck {
  const key = proofKey(env);
  if (!key) return { ok: false, reason: "not_configured" };
  const raw = (proof || "").trim();
  if (!raw) return { ok: false, reason: "missing_proof" };
  const [body, mac, extra] = raw.split(".");
  if (!body || !mac || extra !== undefined) return { ok: false, reason: "invalid_proof" };
  const expected = createHmac("sha256", key).update(body).digest();
  let given: Buffer;
  try {
    given = fromB64url(mac);
  } catch {
    return { ok: false, reason: "invalid_proof" };
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "invalid_proof" };
  let payload: ProofPayload;
  try {
    payload = JSON.parse(fromB64url(body).toString("utf8")) as ProofPayload;
  } catch {
    return { ok: false, reason: "invalid_proof" };
  }
  if (!payload || typeof payload.sub !== "string" || !StrKey.isValidEd25519PublicKey(payload.sub)) return { ok: false, reason: "invalid_proof" };
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= nowMs) return { ok: false, reason: "expired_proof" };
  const net: StellarNetworkName = payload.net === "mainnet" ? "mainnet" : "testnet";
  return { ok: true, account: payload.sub, network: net, exp: payload.exp };
}

/** Header the wallet sends the proof in. */
export const PROOF_HEADER = "x-ramps-proof";

export function proofFromRequest(req: Request, body?: { proof?: unknown } | null): string | null {
  const h = req.headers.get(PROOF_HEADER);
  if (h && h.trim()) return h.trim();
  const b = body && typeof body.proof === "string" ? body.proof.trim() : "";
  return b || null;
}
