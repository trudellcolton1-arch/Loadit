/**
 * MONEYGRAM RAMPS — REST client (server only).
 *
 * Three calls, all authenticated with the partner secret key in `x-api-key`:
 *   POST {base}/v1/sessions                       → session token + widgetUrl
 *   GET  {base}/v1/transactions/{id}/status?sync   → authoritative status
 *   GET  {base}/v1/transactions                    → partner history
 *
 * Every call has a timeout, maps HTTP failures to a typed RampsApiError, and
 * never puts the key, a session token, or the raw upstream body into an error
 * message or a log line.
 */
import { rampsConfig, rampsSecretKey, type RampsConfig } from "./config";

export type RampsApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "upstream"
  | "timeout"
  | "network"
  | "bad_response"
  | "not_configured";

const CODE_BY_STATUS: Record<number, RampsApiErrorCode> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  429: "rate_limited",
};

const MESSAGE_BY_CODE: Record<RampsApiErrorCode, string> = {
  bad_request: "The cash network rejected the request (400).",
  unauthorized: "The cash network rejected the API key (401). Check the key matches the environment.",
  forbidden: "The cash network refused this call (403).",
  not_found: "The cash network has no such transaction for this partner (404).",
  rate_limited: "The cash network is rate limiting this partner (429).",
  upstream: "The cash network's API returned a server error.",
  timeout: "The cash network's API did not answer in time.",
  network: "The cash network's API could not be reached.",
  bad_response: "The cash network's API returned an unexpected body.",
  not_configured: "The cash network's Ramps API is not configured on this environment.",
};

/** Strip anything that looks like a Ramps key or a JWT from text we might surface. */
export function scrubSecrets(text: string): string {
  return text
    .replace(/ramps_[sp]k_[a-z]+_[A-Za-z0-9_-]+/g, "ramps_••••")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "jwt_••••");
}

export class RampsApiError extends Error {
  readonly code: RampsApiErrorCode;
  readonly status: number | null;
  /** Short, scrubbed upstream hint (error/message field), never the raw body. */
  readonly upstream: string | null;

  constructor(code: RampsApiErrorCode, status: number | null, upstream?: string | null) {
    const hint = upstream ? ` ${scrubSecrets(upstream).slice(0, 160)}` : "";
    super(`${MESSAGE_BY_CODE[code]}${hint}`);
    this.name = "RampsApiError";
    this.code = code;
    this.status = status;
    this.upstream = upstream ? scrubSecrets(upstream).slice(0, 160) : null;
  }
}

export interface RampsSession {
  sessionId: string;
  sessionToken: string;
  walletType: "custodial" | "non-custodial" | string;
  /** Always …/widget.html?mode=off-ramp; use widgetUrlForMode() for cash-in. */
  widgetUrl: string;
  language?: string;
}

/**
 * Ramps API transaction status. Field names follow the REST API; anything we
 * have not seen documented is still kept in `raw` so nothing is lost.
 */
export interface RampsTransactionStatus {
  id: string;
  status: string;
  type?: "cash-in" | "cash-out" | string;
  walletAddress?: string;
  mgiTransactionId?: string;
  referenceNumber?: string;
  amount?: number | string;
  depositAddress?: string;
  depositMemo?: string;
  sendAmount?: string | number;
  depositSubmitted?: boolean;
  depositConfirmationRemainingMs?: number;
  createdAt?: string;
  updatedAt?: string;
  raw: Record<string, unknown>;
}

export interface RampsClientOptions {
  fetch?: typeof fetch;
  apiBase?: string;
  secretKey?: string;
  timeoutMs?: number;
  /** Test hook: supply config instead of reading process.env. */
  config?: RampsConfig;
}

export interface RampsClient {
  readonly apiBase: string;
  createSession(input: { walletAddress: string; chain: "stellar" }): Promise<RampsSession>;
  getTransactionStatus(id: string, opts?: { sync?: boolean }): Promise<RampsTransactionStatus>;
  listTransactions(params?: { walletAddress?: string; limit?: number }): Promise<RampsTransactionStatus[]>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function pickString(o: Record<string, unknown>, k: string): string | undefined {
  const v = o[k];
  return typeof v === "string" && v ? v : undefined;
}

export function normalizeTransaction(raw: unknown, fallbackId?: string): RampsTransactionStatus {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  // Some responses wrap the record: { transaction: {...} }.
  const t = (o.transaction && typeof o.transaction === "object" ? (o.transaction as Record<string, unknown>) : o) as Record<string, unknown>;
  const id = pickString(t, "id") ?? pickString(t, "transactionId") ?? fallbackId;
  const status = pickString(t, "status");
  if (!id || !status) throw new RampsApiError("bad_response", null, "status body missing id/status");
  return {
    id,
    status,
    type: pickString(t, "type"),
    walletAddress: pickString(t, "walletAddress"),
    mgiTransactionId: pickString(t, "mgiTransactionId"),
    referenceNumber: pickString(t, "referenceNumber"),
    amount: typeof t.amount === "number" || typeof t.amount === "string" ? (t.amount as number | string) : undefined,
    depositAddress: pickString(t, "depositAddress"),
    depositMemo: pickString(t, "depositMemo"),
    sendAmount: typeof t.sendAmount === "number" || typeof t.sendAmount === "string" ? (t.sendAmount as number | string) : undefined,
    depositSubmitted: typeof t.depositSubmitted === "boolean" ? t.depositSubmitted : undefined,
    depositConfirmationRemainingMs: typeof t.depositConfirmationRemainingMs === "number" ? t.depositConfirmationRemainingMs : undefined,
    createdAt: pickString(t, "createdAt"),
    updatedAt: pickString(t, "updatedAt"),
    raw: t,
  };
}

function upstreamHint(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const o = body as Record<string, unknown>;
  for (const k of ["error", "message", "detail", "code"]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Build a client. Throws RampsApiError("not_configured") when the key or env
 * is missing/mismatched so callers can answer 503 before any network call.
 */
export function createRampsClient(opts: RampsClientOptions = {}): RampsClient {
  const cfg = opts.config ?? rampsConfig();
  const apiBase = (opts.apiBase ?? (cfg.ok ? cfg.apiBase : "")).replace(/\/+$/, "");
  const secretKey = opts.secretKey ?? rampsSecretKey();
  if (!apiBase || !secretKey) {
    throw new RampsApiError("not_configured", null, cfg.ok ? null : cfg.reason);
  }
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call<T>(path: string, init: RequestInit, parse: (body: unknown) => T): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${apiBase}${path}`, {
        ...init,
        headers: { Accept: "application/json", "x-api-key": secretKey!, ...(init.headers || {}) },
        signal: controller.signal,
        cache: "no-store",
      });
    } catch (e) {
      const aborted = e instanceof Error && e.name === "AbortError";
      throw new RampsApiError(aborted ? "timeout" : "network", null);
    } finally {
      clearTimeout(timer);
    }

    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const code = CODE_BY_STATUS[res.status] ?? (res.status >= 500 ? "upstream" : "bad_request");
      throw new RampsApiError(code, res.status, upstreamHint(body));
    }
    return parse(body);
  }

  return {
    apiBase,
    createSession(input) {
      return call(
        "/v1/sessions",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ walletAddress: input.walletAddress, chain: input.chain }),
        },
        (body) => {
          const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
          const sessionToken = pickString(o, "sessionToken");
          const widgetUrl = pickString(o, "widgetUrl");
          const sessionId = pickString(o, "sessionId");
          if (!sessionToken || !widgetUrl || !sessionId) throw new RampsApiError("bad_response", res200(), "session body missing fields");
          return {
            sessionId,
            sessionToken,
            widgetUrl,
            walletType: pickString(o, "walletType") ?? "non-custodial",
            language: pickString(o, "language"),
          };
        }
      );
    },
    getTransactionStatus(id, o = {}) {
      const q = o.sync === false ? "" : "?sync=true";
      return call(`/v1/transactions/${encodeURIComponent(id)}/status${q}`, { method: "GET" }, (body) => normalizeTransaction(body, id));
    },
    listTransactions(params = {}) {
      const q = new URLSearchParams();
      if (params.walletAddress) q.set("walletAddress", params.walletAddress);
      if (params.limit) q.set("limit", String(params.limit));
      const qs = q.toString();
      return call(`/v1/transactions${qs ? `?${qs}` : ""}`, { method: "GET" }, (body) => {
        const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
        const list = Array.isArray(body) ? body : Array.isArray(o.transactions) ? o.transactions : Array.isArray(o.data) ? o.data : [];
        const out: RampsTransactionStatus[] = [];
        for (const item of list) {
          try {
            out.push(normalizeTransaction(item));
          } catch {
            /* skip malformed rows rather than fail the whole list */
          }
        }
        return out;
      });
    },
  };
}

function res200(): number {
  return 200;
}
