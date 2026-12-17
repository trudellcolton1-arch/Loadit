/**
 * MONEYGRAM RAMPS — environment + key configuration (widget + API-key path).
 *
 * The new Ramps integration replaces SEP-10/SEP-24: Loadit's server creates a
 * session with a secret partner key, the browser/WebView embeds MoneyGram's
 * widget, and MoneyGram signs status webhooks with a per-environment Ed25519
 * key. Everything that differs between sandbox and production is derived from
 * MONEYGRAM_RAMPS_ENV here, so no route hardcodes a host.
 *
 * Safety rules enforced here:
 *   - a sandbox key (ramps_sk_sbox_) is only accepted when env is sandbox, and
 *     a production key (ramps_sk_prod_) only when env is production. A mix is
 *     a configuration error, never a silent fallback.
 *   - MONEYGRAM_RAMPS_SECRET_KEY unset = "not configured": routes answer with a
 *     503 JSON body instead of crashing.
 *   - the secret key itself is never part of RampsConfig; read it through
 *     rampsSecretKey() at the one place that needs it (the API client).
 *
 * Env names (values live in Vercel, never in git):
 *   MONEYGRAM_RAMPS_ENV                sandbox (default) | production
 *   MONEYGRAM_RAMPS_SECRET_KEY         ramps_sk_sbox_… / ramps_sk_prod_…  (server only)
 *   MONEYGRAM_RAMPS_PUBLIC_KEY         ramps_pk_…  (optional; the widget SDK takes the
 *                                      session token, so this is informational)
 *   MONEYGRAM_RAMPS_BASE_URL           optional https override of the REST base (e.g. a
 *                                      partner-dev cluster MoneyGram names); default per env
 *   MONEYGRAM_RAMPS_WEBHOOK_HOST       host of the registered webhook URL (default loadit.net)
 *   MONEYGRAM_RAMPS_WEBHOOK_PUBLIC_KEY optional override of MoneyGram's Ed25519 strkey
 *   RAMPS_CHALLENGE_SECRET             optional; signs the wallet-ownership challenge
 */
import { StrKey } from "@stellar/stellar-sdk";

export type RampsEnv = "sandbox" | "production";
export type StellarNetworkName = "testnet" | "mainnet";

export interface RampsEnvHosts {
  env: RampsEnv;
  /** REST base, e.g. https://playground.xramps.moneygram.com/api */
  apiBase: string;
  /** Origin that serves widget.html and the SDK bundle. */
  widgetHost: string;
  /** Browser SDK (not an npm package). */
  sdkUrl: string;
  /** MoneyGram's Ed25519 webhook signing key for this environment (strkey). */
  webhookPublicKey: string;
  /** Stellar network MoneyGram settles on in this environment. */
  network: StellarNetworkName;
  /** Prefix a secret key must carry to be valid for this environment. */
  secretKeyPrefix: string;
}

export const RAMPS_HOSTS: Record<RampsEnv, RampsEnvHosts> = {
  sandbox: {
    env: "sandbox",
    apiBase: "https://playground.xramps.moneygram.com/api",
    widgetHost: "https://playground.xramps.moneygram.com",
    sdkUrl: "https://playground.xramps.moneygram.com/sdk/index.global.js",
    webhookPublicKey: "GCSESAP5ILVM6CWIEGK2SDOCQU7PHVFYYT7JNKRDAQNVQWKD5YEE5ZJ4",
    network: "testnet",
    secretKeyPrefix: "ramps_sk_sbox_",
  },
  production: {
    env: "production",
    apiBase: "https://xramps.moneygram.com/api",
    widgetHost: "https://xramps.moneygram.com",
    sdkUrl: "https://xramps.moneygram.com/sdk/index.global.js",
    webhookPublicKey: "GD5NUMEX7LYHXGXCAD4PGW7JDMOUY2DKRGY5XZHJS5IONVHDKCJYGVCL",
    network: "mainnet",
    secretKeyPrefix: "ramps_sk_prod_",
  },
};

/** Circle USDC issuers by network (prefer `issuer` from a sign payload when present). */
export const USDC_ISSUER: Record<StellarNetworkName, string> = {
  testnet: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  mainnet: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

export const HORIZON_URL: Record<StellarNetworkName, string> = {
  testnet: "https://horizon-testnet.stellar.org",
  mainnet: "https://horizon.stellar.org",
};

export const NETWORK_PASSPHRASE_BY_NAME: Record<StellarNetworkName, string> = {
  testnet: "Test SDF Network ; September 2015",
  mainnet: "Public Global Stellar Network ; September 2015",
};

export const DEFAULT_WEBHOOK_HOST = "loadit.net";
/** Public URL MoneyGram must be given in the partner portal (FQDN, 443, no query). */
export const WEBHOOK_PATH = "/api/webhooks/moneygram-ramps";

export const RAMPS_ENV_VARS = {
  env: "MONEYGRAM_RAMPS_ENV",
  secretKey: "MONEYGRAM_RAMPS_SECRET_KEY",
  publicKey: "MONEYGRAM_RAMPS_PUBLIC_KEY",
  baseUrl: "MONEYGRAM_RAMPS_BASE_URL",
  webhookHost: "MONEYGRAM_RAMPS_WEBHOOK_HOST",
  webhookPublicKey: "MONEYGRAM_RAMPS_WEBHOOK_PUBLIC_KEY",
  challengeSecret: "RAMPS_CHALLENGE_SECRET",
  legacySep: "RAMPS_LEGACY_SEP",
} as const;

export type RampsEnvSource = Record<string, string | undefined>;

export type RampsConfigProblem =
  | "not_configured"
  | "invalid_env"
  | "key_env_mismatch"
  | "invalid_key"
  | "invalid_webhook_public_key"
  | "invalid_webhook_host"
  | "invalid_base_url";

export type RampsConfig =
  | ({
      ok: true;
      /** Host the webhook signature is computed over: no scheme, path, or port. */
      webhookHost: string;
      /** Full URL to paste into the partner portal. */
      webhookUrl: string;
      publicKey: string | null;
      usdcIssuer: string;
      horizon: string;
      passphrase: string;
    } & RampsEnvHosts)
  | { ok: false; reason: RampsConfigProblem; message: string; env: RampsEnv | null };

/** Parse MONEYGRAM_RAMPS_ENV. Unset/empty = sandbox. Anything else unknown = null. */
export function parseRampsEnv(raw: string | undefined): RampsEnv | null {
  const v = (raw || "").trim().toLowerCase();
  if (v === "" || v === "sandbox" || v === "playground" || v === "sbox") return "sandbox";
  if (v === "production" || v === "prod") return "production";
  return null;
}

export function rampsEnv(env: RampsEnvSource = process.env): RampsEnv {
  return parseRampsEnv(env[RAMPS_ENV_VARS.env]) ?? "sandbox";
}

/**
 * Reduce a webhook URL or host to the bare host MoneyGram signs over.
 * "https://loadit.net:443/api/webhooks/x?y=1" → "loadit.net".
 */
export function normalizeWebhookHost(raw: string | undefined): string | null {
  const v = (raw || "").trim().toLowerCase();
  if (!v) return DEFAULT_WEBHOOK_HOST;
  try {
    const u = new URL(v.includes("://") ? v : `https://${v}`);
    const host = u.hostname;
    if (!host || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host) || !host.includes(".")) return null;
    return host;
  } catch {
    return null;
  }
}

/** Which environment a secret key was minted for, from its prefix. */
export function secretKeyEnv(secret: string): RampsEnv | null {
  if (secret.startsWith(RAMPS_HOSTS.sandbox.secretKeyPrefix)) return "sandbox";
  if (secret.startsWith(RAMPS_HOSTS.production.secretKeyPrefix)) return "production";
  return null;
}

/**
 * Resolve the Ramps configuration from the environment. Never throws, never
 * returns the secret key. Routes turn `ok: false` into a 503 JSON reply.
 */
export function rampsConfig(env: RampsEnvSource = process.env): RampsConfig {
  const parsedEnv = parseRampsEnv(env[RAMPS_ENV_VARS.env]);
  if (!parsedEnv) {
    return {
      ok: false,
      reason: "invalid_env",
      env: null,
      message: `${RAMPS_ENV_VARS.env} must be "sandbox" or "production".`,
    };
  }
  const hosts = RAMPS_HOSTS[parsedEnv];

  const secret = (env[RAMPS_ENV_VARS.secretKey] || "").trim();
  if (!secret) {
    return {
      ok: false,
      reason: "not_configured",
      env: parsedEnv,
      message: `${RAMPS_ENV_VARS.secretKey} is not set; the cash network's Ramps API is not configured on this environment.`,
    };
  }
  const keyEnv = secretKeyEnv(secret);
  if (!keyEnv) {
    return {
      ok: false,
      reason: "invalid_key",
      env: parsedEnv,
      message: `${RAMPS_ENV_VARS.secretKey} does not look like a Ramps secret key (expected a ramps_sk_sbox_ or ramps_sk_prod_ prefix).`,
    };
  }
  if (keyEnv !== parsedEnv) {
    return {
      ok: false,
      reason: "key_env_mismatch",
      env: parsedEnv,
      message: `${RAMPS_ENV_VARS.secretKey} is a ${keyEnv} key but ${RAMPS_ENV_VARS.env} is ${parsedEnv}. Refusing to start with mixed environments.`,
    };
  }

  const webhookHost = normalizeWebhookHost(env[RAMPS_ENV_VARS.webhookHost]);
  if (!webhookHost) {
    return {
      ok: false,
      reason: "invalid_webhook_host",
      env: parsedEnv,
      message: `${RAMPS_ENV_VARS.webhookHost} must be a fully qualified domain Loadit owns (default ${DEFAULT_WEBHOOK_HOST}).`,
    };
  }

  const overrideKey = (env[RAMPS_ENV_VARS.webhookPublicKey] || "").trim();
  if (overrideKey && !StrKey.isValidEd25519PublicKey(overrideKey)) {
    return {
      ok: false,
      reason: "invalid_webhook_public_key",
      env: parsedEnv,
      message: `${RAMPS_ENV_VARS.webhookPublicKey} must be a Stellar G… strkey.`,
    };
  }

  const publicKey = (env[RAMPS_ENV_VARS.publicKey] || "").trim() || null;

  const baseOverride = (env[RAMPS_ENV_VARS.baseUrl] || "").trim();
  let apiBase = hosts.apiBase;
  if (baseOverride) {
    try {
      const u = new URL(baseOverride);
      if (u.protocol !== "https:" || !u.hostname.endsWith(".moneygram.com")) throw new Error("host");
      apiBase = u.toString().replace(/\/+$/, "");
    } catch {
      return {
        ok: false,
        reason: "invalid_base_url",
        env: parsedEnv,
        message: `${RAMPS_ENV_VARS.baseUrl} must be an https URL on a moneygram.com host.`,
      };
    }
  }

  return {
    ok: true,
    ...hosts,
    apiBase,
    webhookPublicKey: overrideKey || hosts.webhookPublicKey,
    webhookHost,
    webhookUrl: `https://${webhookHost}${WEBHOOK_PATH}`,
    publicKey,
    usdcIssuer: USDC_ISSUER[hosts.network],
    horizon: HORIZON_URL[hosts.network],
    passphrase: NETWORK_PASSPHRASE_BY_NAME[hosts.network],
  };
}

/** True when a secret key is present and matches the environment. */
export function rampsConfigured(env: RampsEnvSource = process.env): boolean {
  return rampsConfig(env).ok;
}

/**
 * The secret key, for the API client only. Returns null unless the whole
 * configuration is valid (so a mismatched key is never used by accident).
 */
export function rampsSecretKey(env: RampsEnvSource = process.env): string | null {
  if (!rampsConfig(env).ok) return null;
  return (env[RAMPS_ENV_VARS.secretKey] || "").trim() || null;
}

/** RAMPS_LEGACY_SEP=1 keeps the wallet on the old SEP-10/24 flow (cheap fallback during cutover). */
export function legacySepEnabled(env: RampsEnvSource = process.env): boolean {
  const v = (env[RAMPS_ENV_VARS.legacySep] || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export type RampsMode = "on-ramp" | "off-ramp" | "view";

/**
 * The session's widgetUrl always arrives as …/widget.html?mode=off-ramp. For
 * cash-in the value must be REPLACED (the widget reads the first `mode`, so an
 * appended second parameter would leave it on cash-out).
 */
export function widgetUrlForMode(widgetUrl: string, mode: RampsMode): string {
  const u = new URL(widgetUrl);
  u.searchParams.set("mode", mode);
  return u.toString();
}

/** Everything the browser needs to embed the widget. No secrets. */
export interface RampsPublicConfig {
  env: RampsEnv;
  network: StellarNetworkName;
  sdkUrl: string;
  widgetOrigin: string;
  apiBase: string;
  usdcIssuer: string;
  horizon: string;
  passphrase: string;
}

export function rampsPublicConfig(cfg: Extract<RampsConfig, { ok: true }>): RampsPublicConfig {
  return {
    env: cfg.env,
    network: cfg.network,
    sdkUrl: cfg.sdkUrl,
    widgetOrigin: new URL(cfg.widgetHost).origin,
    apiBase: cfg.apiBase,
    usdcIssuer: cfg.usdcIssuer,
    horizon: cfg.horizon,
    passphrase: cfg.passphrase,
  };
}
