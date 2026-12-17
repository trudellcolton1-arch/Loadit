import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveCashOutPayment, stellarAmountString, settlementMemoId, CashOutPayloadError } from "./stellarPayment";
import { USDC_ISSUER, HORIZON_URL, NETWORK_PASSPHRASE_BY_NAME } from "./config";

const TO = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

test("memo present → numeric Memo.id; text memo refused; absent → null", () => {
  const p = resolveCashOutPayment({ chain: "stellar", to: TO, amount: "10.50", asset: "USDC", memo: "1234567890", requiredNetwork: "testnet" });
  assert.equal(p.memoId, "1234567890");
  assert.throws(() => resolveCashOutPayment({ to: TO, amount: "1", memo: "ref-abc", requiredNetwork: "testnet" }), (e: unknown) => e instanceof CashOutPayloadError && e.code === "bad_memo");
  assert.equal(resolveCashOutPayment({ to: TO, amount: "1", requiredNetwork: "testnet" }).memoId, null);
  assert.equal(settlementMemoId("  42 "), "42");
  assert.throws(() => settlementMemoId("18446744073709551616"), CashOutPayloadError);
});

test("issuer follows requiredNetwork; payload issuer wins when present", () => {
  const t = resolveCashOutPayment({ to: TO, amount: "1", requiredNetwork: "testnet" });
  assert.equal(t.issuer, USDC_ISSUER.testnet);
  assert.equal(t.horizon, HORIZON_URL.testnet);
  assert.equal(t.passphrase, NETWORK_PASSPHRASE_BY_NAME.testnet);
  const m = resolveCashOutPayment({ to: TO, amount: "1", requiredNetwork: "mainnet" });
  assert.equal(m.issuer, USDC_ISSUER.mainnet);
  assert.equal(m.passphrase, NETWORK_PASSPHRASE_BY_NAME.mainnet);
  const custom = resolveCashOutPayment({ to: TO, amount: "1", requiredNetwork: "testnet", issuer: USDC_ISSUER.mainnet });
  assert.equal(custom.issuer, USDC_ISSUER.mainnet);
  assert.equal(custom.network, "testnet");
});

test("requiredNetwork always beats the fallback; no network anywhere is an error", () => {
  assert.equal(resolveCashOutPayment({ to: TO, amount: "1", requiredNetwork: "mainnet" }, "testnet").network, "mainnet");
  assert.equal(resolveCashOutPayment({ to: TO, amount: "1" }, "testnet").network, "testnet");
  assert.throws(() => resolveCashOutPayment({ to: TO, amount: "1" }), (e: unknown) => e instanceof CashOutPayloadError && e.code === "missing_network");
  assert.throws(() => resolveCashOutPayment({ to: TO, amount: "1", requiredNetwork: "futurenet" }), CashOutPayloadError);
});

test("amount is an exact Stellar string, never float-rounded", () => {
  assert.equal(stellarAmountString("10.50"), "10.50");
  assert.equal(stellarAmountString(25), "25");
  assert.equal(stellarAmountString("0.1234567"), "0.1234567");
  assert.equal(stellarAmountString("1.123456700"), "1.1234567");
  assert.throws(() => stellarAmountString("1.12345678"), CashOutPayloadError);
  assert.throws(() => stellarAmountString("0"), CashOutPayloadError);
  assert.throws(() => stellarAmountString("-5"), CashOutPayloadError);
  assert.throws(() => stellarAmountString("1e3"), CashOutPayloadError);
  assert.equal(resolveCashOutPayment({ to: TO, amount: 20.1, requiredNetwork: "testnet" }).amount, "20.1");
});

test("chain / asset / destination guards", () => {
  assert.throws(() => resolveCashOutPayment({ chain: "solana", to: TO, amount: "1", requiredNetwork: "mainnet" }), (e: unknown) => e instanceof CashOutPayloadError && e.code === "unsupported_chain");
  assert.throws(() => resolveCashOutPayment({ to: TO, amount: "1", asset: "USDT", requiredNetwork: "testnet" }), (e: unknown) => e instanceof CashOutPayloadError && e.code === "unsupported_asset");
  assert.throws(() => resolveCashOutPayment({ to: "not-an-address", amount: "1", requiredNetwork: "testnet" }), (e: unknown) => e instanceof CashOutPayloadError && e.code === "bad_destination");
  assert.equal(resolveCashOutPayment({ to: TO, amount: "1", tokenAddress: "USDC", requiredNetwork: "testnet" }).assetCode, "USDC");
});
