/**
 * MONEYGRAM RAMPS — cash-out payment resolution (pure, runs in Node and browser).
 *
 * onSignTransaction / RAMPS_SIGN_TRANSACTION hands the wallet:
 *   { chain:'stellar', to, amount, asset:'USDC', memo?, tokenAddress?, issuer?, requiredNetwork? }
 * The wallet must pay exactly `amount` USDC to `to`, with:
 *   - Memo.id(memo) whenever a memo is present (numeric string; Memo.text is
 *     rejected by MoneyGram's deposit check, and omitting it fails too);
 *   - Asset(tokenAddress || 'USDC', issuer ?? Circle issuer for requiredNetwork);
 *   - passphrase + Horizon chosen from requiredNetwork, not from STELLAR_NETWORK.
 * This module decides all of that without touching a key; lib/wallet/stellar.ts
 * builds, signs, and submits.
 */
import { HORIZON_URL, NETWORK_PASSPHRASE_BY_NAME, USDC_ISSUER, type StellarNetworkName } from "./config";

export interface RampsSignPayload {
  chain?: string;
  to: string;
  amount: string | number;
  asset?: string;
  memo?: string | null;
  tokenAddress?: string;
  issuer?: string;
  requiredNetwork?: "testnet" | "mainnet" | string;
  tokenDecimals?: number;
}

export interface ResolvedCashOutPayment {
  network: StellarNetworkName;
  horizon: string;
  passphrase: string;
  destination: string;
  /** Exact Stellar amount string (max 7 dp), never rounded through a float. */
  amount: string;
  assetCode: string;
  issuer: string;
  /** Numeric string for Memo.id, or null when no memo was provided. */
  memoId: string | null;
}

export class CashOutPayloadError extends Error {
  readonly code: "missing_network" | "unsupported_chain" | "unsupported_asset" | "bad_memo" | "bad_amount" | "bad_destination";
  constructor(code: CashOutPayloadError["code"], message: string) {
    super(message);
    this.name = "CashOutPayloadError";
    this.code = code;
  }
}

const G_ADDRESS = /^G[A-Z2-7]{55}$/;

/** Stellar amounts: positive decimal string, max 7 decimals. Keeps the exact digits given. */
export function stellarAmountString(v: string | number): string {
  const s = typeof v === "number" ? v.toString() : String(v).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(s)) {
    // Allow more decimals only if they are zeros; otherwise refuse rather than round.
    const m = s.match(/^(\d+\.\d{7})0+$/);
    if (m) return m[1];
    throw new CashOutPayloadError("bad_amount", `amount "${s}" is not a Stellar amount (positive, up to 7 decimals)`);
  }
  if (Number(s) <= 0) throw new CashOutPayloadError("bad_amount", "amount must be positive");
  return s;
}

export function settlementMemoId(memo: string | null | undefined): string | null {
  const m = (memo ?? "").trim();
  if (!m) return null;
  if (!/^\d+$/.test(m)) throw new CashOutPayloadError("bad_memo", "settlement memo must be a numeric Stellar ID memo (Memo.id), not text");
  // Unsigned 64-bit bound.
  if (BigInt(m) > 18446744073709551615n) throw new CashOutPayloadError("bad_memo", "settlement memo exceeds uint64");
  return m;
}

/**
 * Resolve a sign payload into everything the payment builder needs.
 * `fallbackNetwork` covers widgets deployed before requiredNetwork was added;
 * when the payload carries requiredNetwork it always wins.
 */
export function resolveCashOutPayment(tx: RampsSignPayload, fallbackNetwork?: StellarNetworkName): ResolvedCashOutPayment {
  if (tx.chain && tx.chain !== "stellar") throw new CashOutPayloadError("unsupported_chain", `chain "${tx.chain}" is not stellar`);
  const code = (tx.tokenAddress || tx.asset || "USDC").trim();
  if (code !== "USDC") throw new CashOutPayloadError("unsupported_asset", `asset "${code}" is not USDC`);

  let network: StellarNetworkName;
  if (tx.requiredNetwork === "mainnet" || tx.requiredNetwork === "testnet") network = tx.requiredNetwork;
  else if (tx.requiredNetwork === undefined || tx.requiredNetwork === null || tx.requiredNetwork === "") {
    if (!fallbackNetwork) throw new CashOutPayloadError("missing_network", "sign payload is missing requiredNetwork");
    network = fallbackNetwork;
  } else throw new CashOutPayloadError("missing_network", `unknown requiredNetwork "${tx.requiredNetwork}"`);

  const destination = (tx.to || "").trim();
  if (!G_ADDRESS.test(destination)) throw new CashOutPayloadError("bad_destination", "destination is not a Stellar G-address");

  const issuer = (tx.issuer || "").trim() || USDC_ISSUER[network];
  if (!G_ADDRESS.test(issuer)) throw new CashOutPayloadError("unsupported_asset", "issuer is not a Stellar G-address");

  return {
    network,
    horizon: HORIZON_URL[network],
    passphrase: NETWORK_PASSPHRASE_BY_NAME[network],
    destination,
    amount: stellarAmountString(tx.amount),
    assetCode: code,
    issuer,
    memoId: settlementMemoId(tx.memo),
  };
}
