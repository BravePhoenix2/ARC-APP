import assert from "node:assert/strict";
import { test } from "node:test";
import { boundedRead, matchesProtocolRequest, readProtocolRequest, walletRejected, type PendingProtocolRequest } from "../../lib/protocolSubmission";

const from = `0x${"1".repeat(40)}` as const;
const to = `0x${"2".repeat(40)}` as const;
const request: PendingProtocolRequest = { from, to, data: "0x12345678", value: "12000000000000000000" };

test("recovery records preserve the exact request and reject malformed storage", () => {
  assert.deepEqual(readProtocolRequest(JSON.stringify(request)), request);
  for (const invalid of [null, "{}", "null", "broken", JSON.stringify({ ...request, hash: "0x1234" }), JSON.stringify({ ...request, value: "1.2" }), JSON.stringify({ ...request, data: "0x1" }), JSON.stringify({ ...request, from: to.slice(2) })]) assert.equal(readProtocolRequest(invalid), null);
});

test("a recovery hash must match sender, recipient, calldata and native payment", () => {
  const transaction = { from, to, input: request.data, value: BigInt(request.value) };
  assert.equal(matchesProtocolRequest(request, transaction), true);
  for (const changed of [{ from: to }, { to: from }, { to: null }, { input: "0x" }, { value: BigInt(0) }]) assert.equal(matchesProtocolRequest(request, { ...transaction, ...changed }), false);
});

test("only explicit wallet cancellation clears an uncertain submission", () => {
  for (const error of [{ code: 4001 }, { cause: { code: "user_rejected_request" } }, { name: "UserRejectedRequestError" }]) assert.equal(walletRejected(error), true);
  assert.equal(walletRejected({ name: "UnknownRpcError", message: "An unknown RPC error occurred." }), false);
  const cyclic: { cause?: unknown } = {}; cyclic.cause = cyclic;
  assert.equal(walletRejected(cyclic), false);
});

test("RPC read deadlines settle a stalled request and clear successful timers", async () => {
  await assert.rejects(boundedRead(new Promise(() => {}), 10), /timed out/);
  assert.equal(await boundedRead(Promise.resolve(42), 10_000), 42);
});
