import assert from "node:assert/strict";
import { test } from "node:test";
import { rampsConfig, rampsConfigured, rampsSecretKey, widgetUrlForMode, normalizeWebhookHost, RAMPS_HOSTS, USDC_ISSUER, rampsPublicConfig, legacySepEnabled } from "./config";

// Shape-only fake keys for tests: never real credentials.
const SBOX = "ramps_sk_sbox_testonly000000";
const PROD = "ramps_sk_prod_testonly000000";

test("unset secret key = not configured, never a crash", () => {
  const c = rampsConfig({});
  assert.equal(c.ok, false);
  if (!c.ok) {
    assert.equal(c.reason, "not_configured");
    assert.equal(c.env, "sandbox");
  }
  assert.equal(rampsConfigured({}), false);
  assert.equal(rampsSecretKey({}), null);
});

test("sandbox is the default env and derives sandbox hosts + testnet", () => {
  const c = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX });
  assert.ok(c.ok);
  if (c.ok) {
    assert.equal(c.env, "sandbox");
    assert.equal(c.apiBase, "https://playground.xramps.moneygram.com/api");
    assert.equal(c.sdkUrl, "https://playground.xramps.moneygram.com/sdk/index.global.js");
    assert.equal(c.webhookPublicKey, "GCSESAP5ILVM6CWIEGK2SDOCQU7PHVFYYT7JNKRDAQNVQWKD5YEE5ZJ4");
    assert.equal(c.network, "testnet");
    assert.equal(c.usdcIssuer, USDC_ISSUER.testnet);
    assert.equal(c.webhookHost, "loadit.net");
    assert.equal(c.webhookUrl, "https://loadit.net/api/webhooks/moneygram-ramps");
    assert.ok(!("secretKey" in c), "config must not carry the secret");
    assert.ok(!JSON.stringify(c).includes(SBOX), "config JSON must not contain the key");
  }
});

test("production env derives production hosts + mainnet", () => {
  const c = rampsConfig({ MONEYGRAM_RAMPS_ENV: "production", MONEYGRAM_RAMPS_SECRET_KEY: PROD });
  assert.ok(c.ok);
  if (c.ok) {
    assert.equal(c.apiBase, "https://xramps.moneygram.com/api");
    assert.equal(c.webhookPublicKey, "GD5NUMEX7LYHXGXCAD4PGW7JDMOUY2DKRGY5XZHJS5IONVHDKCJYGVCL");
    assert.equal(c.network, "mainnet");
    assert.equal(c.usdcIssuer, USDC_ISSUER.mainnet);
  }
});

test("mixed key/env is refused in both directions", () => {
  const a = rampsConfig({ MONEYGRAM_RAMPS_ENV: "production", MONEYGRAM_RAMPS_SECRET_KEY: SBOX });
  assert.equal(a.ok, false);
  if (!a.ok) assert.equal(a.reason, "key_env_mismatch");
  const b = rampsConfig({ MONEYGRAM_RAMPS_ENV: "sandbox", MONEYGRAM_RAMPS_SECRET_KEY: PROD });
  assert.equal(b.ok, false);
  if (!b.ok) assert.equal(b.reason, "key_env_mismatch");
  assert.equal(rampsSecretKey({ MONEYGRAM_RAMPS_ENV: "production", MONEYGRAM_RAMPS_SECRET_KEY: SBOX }), null);
});

test("unknown env value and malformed key are configuration errors", () => {
  const a = rampsConfig({ MONEYGRAM_RAMPS_ENV: "staging", MONEYGRAM_RAMPS_SECRET_KEY: SBOX });
  assert.equal(a.ok, false);
  if (!a.ok) assert.equal(a.reason, "invalid_env");
  const b = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: "sk_live_notaramps" });
  assert.equal(b.ok, false);
  if (!b.ok) assert.equal(b.reason, "invalid_key");
});

test("webhook host is normalised to the bare host; overrides are validated", () => {
  assert.equal(normalizeWebhookHost(undefined), "loadit.net");
  assert.equal(normalizeWebhookHost("https://loadit.net:4443/api/webhooks/moneygram-ramps?x=1"), "loadit.net");
  assert.equal(normalizeWebhookHost("LOADIT.NET"), "loadit.net");
  assert.equal(normalizeWebhookHost("203.0.113.10"), null);
  assert.equal(normalizeWebhookHost("localhost"), null);
  const bad = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX, MONEYGRAM_RAMPS_WEBHOOK_HOST: "10.0.0.1" });
  assert.equal(bad.ok, false);
  const badKey = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX, MONEYGRAM_RAMPS_WEBHOOK_PUBLIC_KEY: "not-a-strkey" });
  assert.equal(badKey.ok, false);
  if (!badKey.ok) assert.equal(badKey.reason, "invalid_webhook_public_key");
  const ok = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX, MONEYGRAM_RAMPS_WEBHOOK_PUBLIC_KEY: RAMPS_HOSTS.production.webhookPublicKey });
  assert.ok(ok.ok && ok.webhookPublicKey === RAMPS_HOSTS.production.webhookPublicKey);
});

test("base URL override must be https on a moneygram.com host", () => {
  const ok = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX, MONEYGRAM_RAMPS_BASE_URL: "https://partner-dev.xramps.moneygram.com/api/" });
  assert.ok(ok.ok && ok.apiBase === "https://partner-dev.xramps.moneygram.com/api");
  const bad = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX, MONEYGRAM_RAMPS_BASE_URL: "https://evil.example.com/api" });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.reason, "invalid_base_url");
});

test("widgetUrlForMode replaces mode instead of appending a second one", () => {
  const out = widgetUrlForMode("https://playground.xramps.moneygram.com/widget.html?mode=off-ramp", "on-ramp");
  const u = new URL(out);
  assert.deepEqual(u.searchParams.getAll("mode"), ["on-ramp"]);
  assert.equal(u.pathname, "/widget.html");
  assert.equal(widgetUrlForMode(out, "off-ramp"), "https://playground.xramps.moneygram.com/widget.html?mode=off-ramp");
});

test("public config carries no secret and names the widget origin", () => {
  const c = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX });
  assert.ok(c.ok);
  if (c.ok) {
    const pub = rampsPublicConfig(c);
    assert.equal(pub.widgetOrigin, "https://playground.xramps.moneygram.com");
    assert.ok(!JSON.stringify(pub).includes("ramps_sk"));
  }
});

test("legacy SEP flag", () => {
  assert.equal(legacySepEnabled({}), false);
  assert.equal(legacySepEnabled({ RAMPS_LEGACY_SEP: "1" }), true);
  assert.equal(legacySepEnabled({ RAMPS_LEGACY_SEP: "0" }), false);
});
