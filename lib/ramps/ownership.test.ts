import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, TransactionBuilder, Networks } from "@stellar/stellar-sdk";
import { buildOwnershipChallenge, verifyOwnershipChallenge, issueOwnershipProof, verifyOwnershipProof, ownershipConfigured, challengeKeypair, proofFromRequest, PROOF_HEADER } from "./ownership";

// Test-only secrets, generated here. Nothing real.
const ENV = { RAMPS_CHALLENGE_SECRET: "test-challenge-secret-not-real" };
const user = Keypair.random();

test("not configured → no challenge, no proof; STELLAR_SIGNING_SECRET is the fallback", () => {
  assert.equal(ownershipConfigured({}), false);
  assert.throws(() => buildOwnershipChallenge(user.publicKey(), { network: "testnet", env: {} }), /not_configured/);
  assert.deepEqual(verifyOwnershipProof("anything", {}), { ok: false, reason: "not_configured" });
  const fallback = { STELLAR_SIGNING_SECRET: Keypair.random().secret() };
  assert.equal(ownershipConfigured(fallback), true);
  assert.equal(challengeKeypair(fallback)?.publicKey(), Keypair.fromSecret(fallback.STELLAR_SIGNING_SECRET).publicKey());
  // Arbitrary strings derive a stable keypair.
  assert.equal(challengeKeypair(ENV)?.publicKey(), challengeKeypair(ENV)?.publicKey());
});

test("challenge round-trip: signed by the account → proof; proof verifies and names account + network", () => {
  const { transaction, network_passphrase } = buildOwnershipChallenge(user.publicKey(), { network: "testnet", env: ENV });
  assert.equal(network_passphrase, Networks.TESTNET);
  const tx = TransactionBuilder.fromXDR(transaction, network_passphrase);
  tx.sign(user);
  const v = verifyOwnershipChallenge(tx.toXDR(), { network: "testnet", env: ENV });
  assert.deepEqual(v, { ok: true, account: user.publicKey() });

  const now = 1_800_000_000_000;
  const { proof, expiresAt } = issueOwnershipProof(user.publicKey(), "testnet", ENV, now);
  assert.equal(expiresAt, now + 15 * 60 * 1000);
  const p = verifyOwnershipProof(proof, ENV, now + 60_000);
  assert.ok(p.ok);
  if (p.ok) {
    assert.equal(p.account, user.publicKey());
    assert.equal(p.network, "testnet");
  }
  assert.deepEqual(verifyOwnershipProof(proof, ENV, now + 16 * 60_000), { ok: false, reason: "expired_proof" });
  assert.deepEqual(verifyOwnershipProof(proof.slice(0, -4) + "AAAA", ENV, now), { ok: false, reason: "invalid_proof" });
  assert.deepEqual(verifyOwnershipProof(proof, { RAMPS_CHALLENGE_SECRET: "another-secret" }, now), { ok: false, reason: "invalid_proof" });
  assert.deepEqual(verifyOwnershipProof(null, ENV, now), { ok: false, reason: "missing_proof" });
});

test("unsigned, wrongly-signed, wrong-network, and foreign challenges are refused", () => {
  const { transaction } = buildOwnershipChallenge(user.publicKey(), { network: "testnet", env: ENV });
  const unsigned = verifyOwnershipChallenge(transaction, { network: "testnet", env: ENV });
  assert.deepEqual(unsigned, { ok: false, reason: "not_signed_by_account" });

  const tx = TransactionBuilder.fromXDR(transaction, Networks.TESTNET);
  tx.sign(Keypair.random());
  assert.deepEqual(verifyOwnershipChallenge(tx.toXDR(), { network: "testnet", env: ENV }), { ok: false, reason: "not_signed_by_account" });

  const ok = TransactionBuilder.fromXDR(transaction, Networks.TESTNET);
  ok.sign(user);
  assert.equal(verifyOwnershipChallenge(ok.toXDR(), { network: "mainnet", env: ENV }).ok, false);
  assert.equal(verifyOwnershipChallenge(ok.toXDR(), { network: "testnet", env: { RAMPS_CHALLENGE_SECRET: "other" } }).ok, false);
  assert.deepEqual(verifyOwnershipChallenge("garbage", { network: "testnet", env: ENV }), { ok: false, reason: "invalid_xdr" });
  assert.throws(() => buildOwnershipChallenge("GNOTVALID", { network: "testnet", env: ENV }), /invalid_account/);
});

test("proof is read from the header first, then the body", () => {
  const req = new Request("https://loadit.net/api/ramps/session", { headers: { [PROOF_HEADER]: "hdr" } });
  assert.equal(proofFromRequest(req, { proof: "body" }), "hdr");
  assert.equal(proofFromRequest(new Request("https://loadit.net/x"), { proof: "body" }), "body");
  assert.equal(proofFromRequest(new Request("https://loadit.net/x"), {}), null);
});
