import assert from "node:assert/strict";
import { test } from "node:test";
import { createRampsClient, RampsApiError, scrubSecrets, normalizeTransaction } from "./client";
import { rampsConfig } from "./config";

const SBOX = "ramps_sk_sbox_testonly000000";
const CFG = rampsConfig({ MONEYGRAM_RAMPS_SECRET_KEY: SBOX });
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlMTIzNDU2Nzg5";

type Call = { url: string; init: RequestInit };

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  }) as typeof fetch;
  return { fetch: f, calls };
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("not configured → typed error before any network call", () => {
  assert.throws(() => createRampsClient({ config: rampsConfig({}), fetch: fakeFetch(() => jsonRes(200, {})).fetch }), (e: unknown) => e instanceof RampsApiError && e.code === "not_configured");
});

test("createSession posts walletAddress + chain with x-api-key and JSON", async () => {
  const { fetch, calls } = fakeFetch(() => jsonRes(200, { sessionId: "s1", sessionToken: JWT, widgetUrl: "https://playground.xramps.moneygram.com/widget.html?mode=off-ramp", walletType: "non-custodial" }));
  const c = createRampsClient({ config: CFG, secretKey: SBOX, fetch });
  const s = await c.createSession({ walletAddress: "GABC", chain: "stellar" });
  assert.equal(s.sessionId, "s1");
  assert.equal(s.widgetUrl.endsWith("mode=off-ramp"), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://playground.xramps.moneygram.com/api/v1/sessions");
  assert.equal(calls[0].init.method, "POST");
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h["x-api-key"], SBOX);
  assert.equal(h["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { walletAddress: "GABC", chain: "stellar" });
});

test("status uses sync=true by default and normalises the body", async () => {
  const { fetch, calls } = fakeFetch(() => jsonRes(200, { id: "tx1", status: "completed", type: "cash-in", walletAddress: "GABC", referenceNumber: "12345678" }));
  const c = createRampsClient({ config: CFG, secretKey: SBOX, fetch });
  const t = await c.getTransactionStatus("tx1");
  assert.equal(calls[0].url, "https://playground.xramps.moneygram.com/api/v1/transactions/tx1/status?sync=true");
  assert.equal(t.status, "completed");
  assert.equal(t.referenceNumber, "12345678");
  await c.getTransactionStatus("tx1", { sync: false });
  assert.equal(calls[1].url.endsWith("/status"), true);
});

test("HTTP failures map to typed codes and never leak the key", async () => {
  for (const [status, code] of [[400, "bad_request"], [401, "unauthorized"], [403, "forbidden"], [404, "not_found"], [429, "rate_limited"], [500, "upstream"], [503, "upstream"]] as const) {
    const { fetch } = fakeFetch(() => jsonRes(status, { error: `denied for ${SBOX} ${JWT}` }));
    const c = createRampsClient({ config: CFG, secretKey: SBOX, fetch });
    await assert.rejects(c.getTransactionStatus("x"), (e: unknown) => {
      assert.ok(e instanceof RampsApiError);
      assert.equal(e.code, code);
      assert.equal(e.status, status);
      assert.ok(!e.message.includes(SBOX) && !e.message.includes(JWT), `message leaked a secret: ${e.message}`);
      assert.ok(!(e.upstream ?? "").includes(SBOX));
      return true;
    });
  }
});

test("network failure and timeout are typed", async () => {
  const { fetch } = fakeFetch(() => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(createRampsClient({ config: CFG, secretKey: SBOX, fetch }).listTransactions(), (e: unknown) => e instanceof RampsApiError && e.code === "network");
  const slow = (async (_u: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })) as typeof fetch;
  await assert.rejects(createRampsClient({ config: CFG, secretKey: SBOX, fetch: slow, timeoutMs: 20 }).listTransactions(), (e: unknown) => e instanceof RampsApiError && e.code === "timeout");
});

test("listTransactions accepts array or wrapped bodies and skips malformed rows", async () => {
  const { fetch } = fakeFetch(() => jsonRes(200, { transactions: [{ id: "a", status: "completed" }, { nope: true }] }));
  const list = await createRampsClient({ config: CFG, secretKey: SBOX, fetch }).listTransactions({ walletAddress: "GABC" });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "a");
});

test("scrubSecrets removes keys and JWTs; normalizeTransaction unwraps", () => {
  assert.equal(scrubSecrets(`key ${SBOX} tok ${JWT}`), "key ramps_•••• tok jwt_••••");
  const t = normalizeTransaction({ transaction: { id: "t", status: "created" } });
  assert.equal(t.id, "t");
  assert.throws(() => normalizeTransaction({}), RampsApiError);
});
