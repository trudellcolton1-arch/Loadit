/**
 * FOUNDER PRACTICE — Ramps sandbox session for the server-held TESTNET wallet.
 *
 * Mirrors lib/moneygramSandbox.ts for the widget + API-key path: the practice
 * wallet (MG_TEST_STELLAR_SECRET, testnet only) is the walletAddress, the
 * session comes from the sandbox cluster, and the Expo app embeds the widget
 * in a WebView. Sandbox-only by construction: every entry point refuses when
 * MONEYGRAM_RAMPS_ENV is production or the sign payload names mainnet.
 * The practice wallet's key never leaves the server; cash-out signing for
 * the WebView contract happens here against Horizon testnet.
 */
import { Asset, BASE_FEE, Keypair, Memo, Operation, TransactionBuilder, Account } from "@stellar/stellar-sdk";
import { createRampsClient } from "./client";
import { rampsConfig, rampsPublicConfig, widgetUrlForMode, type RampsMode } from "./config";
import { resolveCashOutPayment, type RampsSignPayload } from "./stellarPayment";
import { describeRampsStatus, isTerminalRampsStatus, type RampsKind } from "./status";
import { defaultRampsStore, type RampsTransactionRecord } from "./store";

function practiceKeypair(): Keypair | null {
  const secret = process.env.MG_TEST_STELLAR_SECRET;
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret);
  } catch {
    return null;
  }
}

export type PracticeRefusal = "production_env" | "not_configured" | "no_practice_wallet";

function guard(): { ok: true; kp: Keypair; cfg: Extract<ReturnType<typeof rampsConfig>, { ok: true }> } | { ok: false; reason: PracticeRefusal } {
  const cfg = rampsConfig();
  if (cfg.env === "production") return { ok: false, reason: "production_env" };
  if (!cfg.ok) return { ok: false, reason: "not_configured" };
  const kp = practiceKeypair();
  if (!kp) return { ok: false, reason: "no_practice_wallet" };
  return { ok: true, kp, cfg };
}

export function rampsPracticeState(): { configured: boolean; env: "sandbox" | "production"; reason?: PracticeRefusal; account: string | null } {
  const g = guard();
  const env = rampsConfig().env ?? "sandbox";
  return g.ok ? { configured: true, env, account: g.kp.publicKey() } : { configured: false, env, reason: g.reason, account: null };
}

/** Start a sandbox session for the practice wallet. Throws Error(reason) when refused. */
export async function startRampsPracticeSession(mode: RampsMode) {
  const g = guard();
  if (!g.ok) throw new Error(g.reason);
  const client = createRampsClient({ config: g.cfg });
  const session = await client.createSession({ walletAddress: g.kp.publicKey(), chain: "stellar" });
  return {
    mode,
    sessionId: session.sessionId,
    sessionToken: session.sessionToken,
    widgetUrl: widgetUrlForMode(session.widgetUrl, mode),
    walletType: session.walletType,
    account: g.kp.publicKey(),
    wallet: { address: g.kp.publicKey(), chain: "stellar" as const, asset: "USDC" as const, walletType: "non-custodial" as const },
    ...rampsPublicConfig(g.cfg),
  };
}

/** Persist ids from RAMPS_TRANSACTION_CREATED for the practice wallet (webhook correlation). */
export async function registerRampsPracticeTx(input: { id: string; mgiTransactionId?: string | null; type: string; amount?: number | string | null; status?: string | null }) {
  const g = guard();
  if (!g.ok) throw new Error(g.reason);
  const store = defaultRampsStore();
  const now = new Date().toISOString();
  const existing = await store.getTransaction(input.id);
  if (existing && existing.walletAddress !== g.kp.publicKey()) throw new Error("not_found");
  const kind: RampsKind = input.type === "cash-out" || input.type === "off-ramp" ? "cash-out" : "cash-in";
  const rec: RampsTransactionRecord = existing
    ? { ...existing, mgiTxId: existing.mgiTxId ?? input.mgiTransactionId ?? null, amount: existing.amount ?? (input.amount != null ? String(input.amount) : null), updatedAt: now }
    : {
        rampsTxId: input.id,
        mgiTxId: input.mgiTransactionId ?? null,
        walletAddress: g.kp.publicKey(),
        kind,
        status: input.status || "created",
        lastStatusAt: now,
        lastWebhookStatus: null,
        lastWebhookAt: null,
        referenceNumber: null,
        amount: input.amount != null ? String(input.amount) : null,
        env: g.cfg.env,
        loaditConfirmation: "none",
        createdAt: now,
        updatedAt: now,
      };
  await store.upsertTransaction(rec);
  return { id: rec.rampsTxId, kind: rec.kind, status: rec.status, durable: store.durable };
}

/** Authoritative status (sync=true) of a practice transaction. */
export async function rampsPracticeStatus(id: string) {
  const g = guard();
  if (!g.ok) throw new Error(g.reason);
  const client = createRampsClient({ config: g.cfg });
  const live = await client.getTransactionStatus(id, { sync: true });
  const store = defaultRampsStore();
  const existing = await store.getTransaction(id);
  if (existing && existing.walletAddress !== g.kp.publicKey()) throw new Error("not_found");
  if (!existing && live.walletAddress && live.walletAddress !== g.kp.publicKey()) throw new Error("not_found");
  const kind: RampsKind = existing?.kind ?? (live.type === "cash-in" || live.type === "on-ramp" ? "cash-in" : "cash-out");
  const now = new Date().toISOString();
  const rec: RampsTransactionRecord = {
    rampsTxId: id,
    mgiTxId: existing?.mgiTxId ?? live.mgiTransactionId ?? null,
    walletAddress: g.kp.publicKey(),
    kind,
    status: live.status,
    lastStatusAt: now,
    lastWebhookStatus: existing?.lastWebhookStatus ?? null,
    lastWebhookAt: existing?.lastWebhookAt ?? null,
    referenceNumber: live.referenceNumber ?? existing?.referenceNumber ?? null,
    amount: existing?.amount ?? (live.amount !== undefined ? String(live.amount) : null),
    env: g.cfg.env,
    loaditConfirmation: existing?.loaditConfirmation ?? "none",
    createdAt: existing?.createdAt ?? live.createdAt ?? now,
    updatedAt: now,
  };
  await store.upsertTransaction(rec).catch(() => undefined);
  return {
    id,
    kind,
    status: rec.status,
    referenceNumber: rec.referenceNumber,
    amount: rec.amount,
    terminal: isTerminalRampsStatus(rec.status, kind),
    view: describeRampsStatus(rec.status, kind),
    confirmation: rec.loaditConfirmation,
    mode: "sandbox" as const,
  };
}

/**
 * Sign + submit the practice wallet's USDC payment for a sandbox cash-out
 * (RAMPS_SIGN_TRANSACTION from the Expo WebView). Testnet only: a payload that
 * names mainnet is refused before any key is touched.
 */
export async function signRampsPracticeCashOut(payload: RampsSignPayload): Promise<{ txHash: string; walletAddress: string }> {
  const g = guard();
  if (!g.ok) throw new Error(g.reason);
  const plan = resolveCashOutPayment(payload, "testnet");
  if (plan.network !== "testnet") throw new Error("mainnet_refused");

  const res = await fetch(`${plan.horizon}/accounts/${g.kp.publicKey()}`, { cache: "no-store" });
  if (!res.ok) throw new Error("account_missing");
  const acct = (await res.json()) as { id: string; sequence: string };
  const builder = new TransactionBuilder(new Account(acct.id, acct.sequence), { fee: String(Number(BASE_FEE) * 10), networkPassphrase: plan.passphrase })
    .addOperation(Operation.payment({ destination: plan.destination, asset: new Asset(plan.assetCode, plan.issuer), amount: plan.amount }))
    .setTimeout(180);
  if (plan.memoId) builder.addMemo(Memo.id(plan.memoId));
  const tx = builder.build();
  tx.sign(g.kp);
  const submit = await fetch(`${plan.horizon}/transactions`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ tx: tx.toEnvelope().toXDR("base64") }),
  });
  const data = (await submit.json().catch(() => ({}))) as { hash?: string; extras?: { result_codes?: { transaction?: string; operations?: string[] } } };
  if (!submit.ok || !data.hash) {
    const codes = data.extras?.result_codes;
    throw new Error(`submit_failed: ${codes ? [codes.transaction, ...(codes.operations || [])].filter(Boolean).join(", ") : `http ${submit.status}`}`);
  }
  return { txHash: data.hash, walletAddress: g.kp.publicKey() };
}
