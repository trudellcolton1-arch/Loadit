import { API_BASE, AERO_API_KEY } from "./config";

export interface Intent {
  payment_method: string;
  asset: string;
  amount_usd: number;
  destination?: string;
}
export interface Route {
  network_name: string;
  loadit_fee_usd: number;
  fee_pct?: number;
  total_usd?: number;
  legacy_fee_usd: number;
  savings_usd: number;
  savings_pct: number;
  eta: string;
}
/** Live provider quote from the HQ (Hylaq) routing service, via the backend. */
export interface HQLiveQuote {
  provider: string;
  rail: string;
  fee_usd: number;
  spread_pct: number;
  eta_minutes: number;
  asset_out: number;
  price_usd: number;
  savings_usd: number;
  mode: string;
}

export interface IntentResult {
  ok: boolean;
  ai: boolean;
  fees_live: boolean;
  intent: Intent;
  route: Route;
  hq?: HQLiveQuote;
  explanation: string;
}

/** Natural-language money request → grounded route (AI Intent Router). */
export async function routeIntent(message: string): Promise<IntentResult> {
  const res = await fetch(`${API_BASE}/api/intent`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  return res.json();
}

/** Direct structured route via the public AERO API. */
export async function computeRoute(params: {
  amount_usd: number;
  asset: string;
  payment_method?: string;
}) {
  const res = await fetch(`${API_BASE}/api/v1/route?key=${AERO_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return res.json();
}

export interface HQMessage {
  role: "user" | "assistant";
  content: string;
}
export interface HQResult {
  ok: boolean;
  ai?: boolean;
  fallback?: boolean;
  fees_live?: boolean;
  reply?: string;
  intent?: Intent;
  route?: Route & { asset: string; amount_usd: number; payment_method?: string };
  hq?: HQLiveQuote;
}

/**
 * HQ — your AI. Send the running chat thread; HQ replies, and when the
 * message is a money move it also returns a grounded route to render inline.
 */
export async function askHQ(messages: HQMessage[]): Promise<HQResult> {
  const res = await fetch(`${API_BASE}/api/hq`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  return res.json();
}

/** One provider quote from the HQ (Hylaq) routing service. */
export interface HQProviderQuote {
  provider: string;
  rail: string;
  feeUsd: number;
  spreadPct: number;
  etaMinutes: number;
  accepts: boolean;
  source: string;
  note?: string;
  assetOut: number;
}

/** Full HQ quote payload, proxied verbatim by the backend (key stays server-side). */
export interface HQRouteQuote {
  ok?: boolean; // present (false) only on backend error responses
  reason?: string;
  best?: HQProviderQuote;
  quotes?: HQProviderQuote[];
  priceUsd?: number;
  savingsUsd?: number;
  mode?: string; // "sandbox" → show the test-mode badge, never hide it
  receipt?: { statement?: string; attestation?: { model?: string; ts?: string; reqId?: string } };
  /** Execution handle for the chosen provider (Zero Hash / Transak / MoonPay / MoneyGram SDKs). */
  execute?: { provider?: string; rail?: string } & Record<string, unknown>;
  /** Quantum receipt (post-quantum signed; loadit.net/verify/<id>). */
  quantum?: {
    id: string;
    url: string;
    alg: string;
    pubkeyFp: string;
    entropy: "hq-qrng" | "csprng";
    calibration: string;
  };
}

/**
 * Live provider quote — talks to loadit.net's backend, never to HQ directly.
 * The HQ key lives on the server and is never shipped in the app.
 */
export async function getRoute(
  amountUsd: number,
  asset: string,
  payMethod?: string,
  wallet?: string
): Promise<HQRouteQuote> {
  const res = await fetch(`${API_BASE}/api/quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountUsd, asset, payMethod, wallet }),
  });
  return res.json();
}

export interface SwapPlan {
  fromAsset: string;
  fromChain: string;
  toAsset: string;
  toChain: string;
  steps: { kind: string; detail: string }[];
  estCostPct: number;
  provider: string | null;
  note: string;
}
export interface MoneyGramPlan {
  ok: boolean;
  reason?: string;
  amountUsd: number;
  asset: string;
  wallet: string;
  loaditFeeUsd: number;
  feePct: number;
  swap: SwapPlan;
  swapFeeUsd?: number;
  steps: { n: number; title: string; detail: string }[];
  configured: boolean;
}

/**
 * Plan a MoneyGram cash → USDC(Stellar) → chosen-asset route. Talks only to
 * loadit.net; the swap executor and live anchor are configured server-side.
 */
export async function getMoneyGramPlan(
  amountUsd: number,
  asset: string,
  wallet: string
): Promise<MoneyGramPlan> {
  const res = await fetch(`${API_BASE}/api/onramp/moneygram`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountUsd, asset, wallet }),
  });
  return res.json();
}

export interface HandleProfile {
  id: string;
  handle: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  links: { label: string; url: string }[];
  accountType: string | null;
  profileTheme: string | null;
  preferredReceiveAsset: string | null;
  addresses: {
    solana: string | null;
    evm: string | null;
    bitcoin: string | null;
    usdc: string | null;
  };
}
export interface MyHandleResult {
  ok: boolean;
  linked: boolean;
  reason?: string;
  profile?: HandleProfile;
}

/** The signed-in user's own Hylaq @handle (verified server-side via their token). */
export async function getMyHandle(token?: string): Promise<MyHandleResult> {
  const res = await fetch(`${API_BASE}/api/handle/me`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  return res.json();
}

/** Resolve any public Hylaq @handle → profile + receive addresses. */
export async function resolveHandle(name: string): Promise<{ ok: boolean; profile?: HandleProfile; reason?: string }> {
  const clean = name.replace(/^@/, "").trim();
  const res = await fetch(`${API_BASE}/api/handle/${encodeURIComponent(clean)}`);
  return res.json();
}

export type OnrampProvider = "coinbase" | "stripe";

export interface OnrampResult {
  ok: boolean;
  provider?: OnrampProvider;
  url?: string;
  configured?: boolean;
  reason?: string;
  message?: string;
}

/**
 * Ask the backend for a non-custodial on-ramp session. The returned URL opens
 * the licensed provider's hosted flow (KYC + cash/card→crypto), delivering to
 * the user's own wallet. Loadit never touches funds.
 */
export async function getOnramp(
  provider: OnrampProvider,
  params: { amount_usd: number; asset: string; wallet: string }
): Promise<OnrampResult> {
  const res = await fetch(`${API_BASE}/api/onramp/${provider}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return res.json();
}

/** HQ provider preference: which licensed on-ramp to try first for an asset. */
export function preferredProvider(asset: string): OnrampProvider {
  // Coinbase covers BTC/SOL/XRP natively; Stripe is great for card→USDC/ETH.
  return ["BTC", "SOL", "XRP"].includes(asset.toUpperCase()) ? "coinbase" : "stripe";
}

/* ---------- rail runtime (owner-gated; server enforces the email gate) ---------- */

export type RailMode = "live" | "sim";

export interface RailRouteLeg {
  kind: "intake" | "convert" | "payout";
  via: string;
  detail: string;
}

/** UVCE conversion plan (patent §7.2) — HQ-governed, estimates only. */
export interface RailConversionPlan {
  normalized: {
    schema: "uvce.v1";
    valueIn: { form: string; amountUsd: number; via: string };
    valueOut: { asset: string; chain: string; wallet: string };
    settlement: "non_custodial";
  };
  legs: RailRouteLeg[];
  venues: {
    venueId: string;
    label: string;
    kind: string;
    slippageBps: number;
    depth: number;
    volatilityBps: number;
    counterpartyRisk: number;
    score: number;
    selected: boolean;
  }[];
  forecast: {
    volatilityBps: number;
    driftBps: number;
    liquidityOutlook: string;
    action: "execute_now" | "brief_defer";
    deferMs: number;
    confidence: number;
    summary: string;
  };
  fees: {
    loaditFeeUsd: number;
    swapFeeUsd: number;
    venueCostUsd: number;
    networkFeeUsd: number;
    totalUsd: number;
    totalPct: number;
  };
  directives: { seq: number; from: "HQ" | "UVCE"; note: string }[];
  program: { targetAsset: string; splitSettlement: boolean; deferral: string };
  estimates: true;
}

export interface RailQuote {
  quoteId: string;
  amountUsd: number;
  loaditFeeUsd: number;
  ttlMs: number;
  lockedAt: number;
  expiresAt: number;
  healed: boolean;
  route: {
    routeId: string;
    doorId: string;
    doorLabel: string;
    score: number;
    breakdown?: {
      fee: number;
      time: number;
      liquidity: number;
      risk: number;
      certification: number;
    };
    feeUsd: number;
    etaSeconds: number;
    confirmable: boolean;
    settlement: string;
    legs: RailRouteLeg[];
    conversion?: RailConversionPlan;
  };
}

export interface RailPayment {
  id: string;
  state:
    | "quoted"
    | "intake_pending"
    | "intake_confirmed"
    | "converting"
    | "paying_out"
    | "settled"
    | "failed"
    | "healing";
  healCount: number;
  lastError: string | null;
  intent: { amountUsd: number; outcome: { asset: string; wallet: string } };
  quote: RailQuote;
  quoteCount: number;
  intake: {
    internalRef: string;
    doorId: string;
    status: string;
    partnerTxId: string | null;
    instructions: string | null;
  } | null;
  receipt: {
    receiptRef: string;
    amountUsd: number;
    deliveredTo: string;
    replayed: boolean;
    at: string;
  } | null;
  history: { at: string; from: string | null; to: string; note?: string }[];
}

export interface RailResponse {
  /** HTTP status — 401/403 mean the gate refused this account. */
  status: number;
  ok?: boolean;
  reason?: string;
  message?: string;
  payment?: RailPayment;
  mode?: RailMode;
  simulated?: boolean;
  moneygram_certification?: "CLEARED" | "IN_FLIGHT";
  notice?: string;
  payouts_recorded?: number;
}

/**
 * One rail action against the authenticated /api/rail route. The Hylaq access
 * token is the identity — the server verifies it and refuses any account
 * that is not the rail owner (401/403), regardless of what the UI shows.
 */
export async function railAction(
  token: string | undefined,
  body: {
    action: "create" | "get" | "intake" | "confirm" | "settle" | "heal" | "kill_pipe";
    mode: RailMode;
    paymentId?: string;
    intent?: { amountUsd: number; outcome: { asset: string; wallet: string } };
    pipe?: "payout" | "convert";
  }
): Promise<RailResponse> {
  const res = await fetch(`${API_BASE}/api/rail`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  let json: Omit<RailResponse, "status"> = {};
  try {
    json = (await res.json()) as Omit<RailResponse, "status">;
  } catch {
    /* non-JSON error body */
  }
  return { status: res.status, ...json };
}

/* ---------- founder practice run (MoneyGram TESTNET sandbox) ---------- */

export interface MgSandboxDeposit {
  ok: boolean;
  reason?: string;
  mode?: string; // always "sandbox"
  url?: string; // MoneyGram-hosted sandbox deposit UI
  id?: string; // SEP-24 transaction id at the anchor
  account?: string;
  anchor?: string;
}

export interface MgSandboxStatus {
  ok: boolean;
  reason?: string;
  id?: string;
  status?: string;
  amountIn?: string;
  amountOut?: string;
  message?: string;
}

/** Start a real SEP-24 deposit at MoneyGram's testnet anchor (test money). Owner-gated. */
export async function startMgSandboxDeposit(amountUsd: number, token?: string): Promise<MgSandboxDeposit> {
  const res = await fetch(`${API_BASE}/api/practice/moneygram`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ amountUsd }),
  });
  return res.json();
}

/** Live status of a sandbox deposit, straight from the anchor. */
export async function getMgSandboxStatus(id: string, token?: string): Promise<MgSandboxStatus> {
  const res = await fetch(`${API_BASE}/api/practice/moneygram?id=${encodeURIComponent(id)}`, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  return res.json();
}

/* ---------- founder practice run (Ramps widget + API keys, SANDBOX cluster) ---------- */

export interface RampsPracticeSession {
  ok: boolean;
  reason?: string;
  message?: string;
  mode?: "on-ramp" | "off-ramp";
  sessionId?: string;
  sessionToken?: string;
  widgetUrl?: string;
  sdkUrl?: string;
  widgetOrigin?: string;
  apiBase?: string;
  network?: "testnet" | "mainnet";
  env?: "sandbox" | "production";
  account?: string;
  usdcIssuer?: string;
  horizon?: string;
  wallet?: { address: string; chain: "stellar"; asset: "USDC"; walletType: "non-custodial" };
}

export interface RampsPracticeStatus {
  ok: boolean;
  reason?: string;
  id?: string;
  kind?: "cash-in" | "cash-out";
  status?: string;
  referenceNumber?: string | null;
  amount?: string | null;
  terminal?: boolean;
  view?: { title: string; detail: string; tone: string; step: number };
}

function ownerHeaders(token?: string): Record<string, string> {
  return { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/** Sandbox Ramps session for the server-held practice wallet. Owner-gated; refuses production. */
export async function startRampsPracticeSession(mode: "on-ramp" | "off-ramp", token?: string): Promise<RampsPracticeSession> {
  const res = await fetch(`${API_BASE}/api/practice/moneygram`, { method: "POST", headers: ownerHeaders(token), body: JSON.stringify({ ramps: true, mode }) });
  return res.json();
}

/** Persist the ids from RAMPS_TRANSACTION_CREATED so webhooks can be matched. */
export async function registerRampsPracticeTx(tx: { id: string; mgiTransactionId?: string; type: string; amount?: number; status?: string }, token?: string): Promise<{ ok: boolean; reason?: string }> {
  const res = await fetch(`${API_BASE}/api/practice/moneygram`, { method: "POST", headers: ownerHeaders(token), body: JSON.stringify({ ramps: true, register: tx }) });
  return res.json();
}

/** Server-side testnet signing for RAMPS_SIGN_TRANSACTION (practice wallet only). */
export async function signRampsPracticeCashOut(payload: Record<string, unknown>, token?: string): Promise<{ ok: boolean; reason?: string; message?: string; txHash?: string; walletAddress?: string }> {
  const res = await fetch(`${API_BASE}/api/practice/moneygram`, { method: "POST", headers: ownerHeaders(token), body: JSON.stringify({ ramps: true, sign: payload }) });
  return res.json();
}

/** Authoritative status (sync=true) of a practice Ramps transaction. */
export async function getRampsPracticeStatus(id: string, token?: string): Promise<RampsPracticeStatus> {
  const res = await fetch(`${API_BASE}/api/practice/moneygram?ramps=1&id=${encodeURIComponent(id)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return res.json();
}
