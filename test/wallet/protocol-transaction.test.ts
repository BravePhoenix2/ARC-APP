import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { encodeFunctionData, type Hash } from "viem";
import { collectionAbi, usdcAmount } from "../../lib/protocol";
import type { EmbeddedSender, EmbeddedTransaction } from "../../hooks/useEmbeddedTransaction";
import ts from "typescript";
import type { useProtocolTransaction as TransactionHook } from "../../hooks/useProtocolTransaction";

const require = createRequire(import.meta.url);
const walletA = `0x${"1".repeat(40)}`;
const walletB = `0x${"2".repeat(40)}`;
const collection = `0x${"3".repeat(40)}` as const;
const hash = `0x${"a".repeat(64)}` as Hash;
const account = { identity: "account-a", authenticated: true, walletAddress: walletA, headers: {} };
const wallet = { address: walletA, isConnected: true, isWrongNetwork: false, switchToArc: async () => {} };
let writes = 0;
let receipt: () => Promise<{ status: string; from: string; to: string }>;
let estimate: () => Promise<bigint>;
let embedded: EmbeddedSender | null;
let sender: (request: EmbeddedTransaction) => Promise<Hash>;
let lookup: () => Promise<{ from: string; to: string; input: string; value: bigint }>;
let nonce = 0;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storage = new Map<string, string>();
const parameters = { address: collection, abi: collectionAbi, functionName: "mint", args: [BigInt(1)], value: usdcAmount("12.24"), chainId: 5042002 } as const;
let renderer: ReactTestRenderer | undefined;
let transaction!: ReturnType<typeof TransactionHook>;
const deps: Record<string, unknown> = {
  "wagmi": { usePublicClient: () => ({ estimateContractGas: () => estimate(), getTransactionCount: async () => nonce, waitForTransactionReceipt: () => receipt(), getTransactionReceipt: () => receipt(), getTransaction: () => lookup() }), useWriteContract: () => ({ writeContractAsync: async () => { writes++; return hash; } }) },
  "@/hooks/useEmbeddedTransaction": { useEmbeddedTransaction: () => embedded },
  "@/lib/protocolSubmission": require("../../lib/protocolSubmission"),
  "@/hooks/useWallet": { useWallet: () => wallet },
  "@/hooks/useArtiqAccount": { useArtiqAccount: () => account },
  "@/lib/arcConfig": { arcChain: { id: 5042002 } },
  "@/lib/protocol": { protocol: { isTestnet: true }, transactionError: (error: Error) => error.message },
  "@/lib/testerActivityQueue": { queueTesterActivity: () => {}, syncTesterActivity: async () => {} },
};
const source = readFileSync(new URL("../../hooks/useProtocolTransaction.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
const output = { exports: {} as { useProtocolTransaction: typeof TransactionHook } };
new Function("require", "module", "exports", code)((name: string) => deps[name] ?? require(name), output, output.exports);
function Harness() { transaction = output.exports.useProtocolTransaction(); return null; }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { resolve, promise }; }

beforeEach(() => {
  writes = 0; account.identity = "account-a"; account.walletAddress = walletA; wallet.address = walletA;
  receipt = async () => ({ status: "success", from: walletA, to: collection });
  estimate = async () => BigInt(100_000); nonce = 0; embedded = null; sender = async () => hash;
  lookup = async () => ({ from: walletA, to: collection, input: encodeFunctionData(parameters), value: parameters.value });
  storage.clear();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage); else Reflect.deleteProperty(globalThis, "localStorage"); });

test("changing wallet during a preflight check prevents submitting from the newly selected account", async () => {
  const check = deferred<void>();
  await act(async () => { renderer = create(React.createElement(Harness)); });
  let running!: Promise<void>;
  await act(async () => { running = transaction.run(async (write) => { await check.promise; return write(parameters as unknown as Parameters<typeof write>[0]); }); });
  account.identity = "account-b"; wallet.address = walletB;
  await act(async () => renderer!.update(React.createElement(Harness)));
  await act(async () => { check.resolve(); await running; });
  assert.equal(writes, 0, "preflight from one account must not submit through another wallet");
  assert.equal(transaction.hash, null); assert.equal(transaction.error, ""); assert.equal(transaction.pending, false);
});

test("a pending transaction finishing after account switch does not expose stale feedback in the new account", async () => {
  const confirmed = deferred<{ status: string; from: string; to: string }>(); receipt = () => confirmed.promise;
  await act(async () => { renderer = create(React.createElement(Harness)); });
  let running!: Promise<void>; let savedHash: Hash | undefined;
  await act(async () => { running = transaction.run(async (write) => write(parameters as unknown as Parameters<typeof write>[0]), async (value) => { savedHash = value; throw new Error("Old account registration failed"); }); });
  assert.equal(transaction.hash, hash); assert.equal(transaction.pending, true);
  account.identity = "account-b"; wallet.address = walletB;
  await act(async () => renderer!.update(React.createElement(Harness)));
  assert.equal(transaction.hash, null); assert.equal(transaction.error, "");
  await act(async () => { confirmed.resolve({ status: "success", from: walletA, to: collection }); await running; });
  assert.equal(savedHash, hash, "the original recovery callback retains its submitted hash");
  assert.equal(transaction.error, ""); assert.equal(transaction.hash, null); assert.equal(transaction.pending, false);
});

test("RPC failures before signing release the controls and never open a wallet", async () => {
  estimate = async () => { throw new Error("Request exceeds defined limit."); };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(writes, 0); assert.equal(transaction.pending, false); assert.equal(transaction.unresolved, false); assert.equal(storage.size, 0);
  assert.match(transaction.error, /defined limit/);
  estimate = async () => BigInt(100_000);
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(writes, 1); assert.equal(transaction.error, "");
});

test("Privy receives the exact contract calldata, native USDC value, gas and selected wallet", async () => {
  let submitted: EmbeddedTransaction | undefined; let selected: string | undefined;
  embedded = { ready: true, address: walletA, send: async (request, wallet) => { submitted = request; selected = wallet; return hash; } };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(writes, 0, "embedded wallets must bypass the wagmi injected connector");
  assert.deepEqual(submitted, { to: collection, data: encodeFunctionData(parameters), value: parameters.value, gas: BigInt(120_000), nonce: 0, chainId: 5042002 });
  assert.equal(selected, walletA); assert.equal(transaction.hash, hash); assert.equal(transaction.unresolved, false);
});

test("cancelling a Privy request restores the controls and permits a fresh request", async () => {
  sender = async () => { throw Object.assign(new Error("Cancelled"), { code: 4001 }); };
  embedded = { ready: true, address: walletA, send: (request) => sender(request) };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(transaction.pending, false); assert.equal(transaction.unresolved, false); assert.equal(storage.size, 0);
  sender = async () => hash;
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(transaction.hash, hash); assert.equal(transaction.error, "");
});

test("a confirmation RPC error retains the hash and rechecks without another wallet request", async () => {
  let synchronized = 0;
  receipt = async () => { throw new Error("RPC unavailable"); };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0]), async () => { synchronized++; }));
  assert.equal(transaction.pending, false); assert.equal(transaction.unresolved, true); assert.equal(transaction.hash, hash);
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(writes, 1, "an unconfirmed request must not be sent twice");
  receipt = async () => ({ status: "success", from: walletA, to: collection });
  await act(async () => transaction.checkStatus());
  assert.equal(writes, 1); assert.equal(synchronized, 1); assert.equal(transaction.unresolved, false); assert.equal(storage.size, 0);
});

test("a submitted hash survives a reload and can be confirmed without signing again", async () => {
  receipt = async () => { throw new Error("RPC unavailable"); };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  await act(async () => renderer!.unmount());
  await act(async () => { renderer = create(React.createElement(Harness)); });
  assert.equal(transaction.hash, hash); assert.equal(transaction.unresolved, true);
  receipt = async () => ({ status: "success", from: walletA, to: collection });
  await act(async () => transaction.checkStatus());
  assert.equal(writes, 1); assert.equal(transaction.unresolved, false);
});

test("an unknown wallet RPC error cannot trigger a duplicate and recovery verifies exact calldata", async () => {
  embedded = { ready: true, address: walletA, send: async () => { throw new Error("Unknown RPC error"); } };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  assert.equal(transaction.pending, false); assert.equal(transaction.unresolved, true); assert.equal(transaction.hash, null);
  lookup = async () => ({ from: walletA, to: collection, input: "0x", value: parameters.value });
  await act(async () => transaction.checkStatus(hash));
  assert.match(transaction.error, /does not match/); assert.equal(transaction.unresolved, true);
  lookup = async () => ({ from: walletA, to: collection, input: encodeFunctionData(parameters), value: parameters.value });
  await act(async () => transaction.checkStatus(hash));
  assert.equal(transaction.unresolved, false); assert.equal(writes, 0);
});

test("changing wallets during gas estimation prevents opening either wallet", async () => {
  const checked = deferred<bigint>(); estimate = () => checked.promise;
  await act(async () => { renderer = create(React.createElement(Harness)); });
  let running!: Promise<void>;
  await act(async () => { running = transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])); });
  wallet.address = walletB; account.identity = "account-b";
  await act(async () => renderer!.update(React.createElement(Harness)));
  await act(async () => { checked.resolve(BigInt(100_000)); await running; });
  assert.equal(writes, 0); assert.equal(storage.size, 0); assert.equal(transaction.error, "");
});

test("a cancelled unknown request can be retried only while confirmed and pending wallet activity is unchanged", async () => {
  embedded = { ready: true, address: walletA, send: async () => { throw new Error("Unknown RPC error"); } };
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await act(async () => transaction.run((write) => write(parameters as unknown as Parameters<typeof write>[0])));
  nonce = 1;
  await act(async () => transaction.clearCancelledRequest());
  assert.equal(transaction.unresolved, true); assert.match(transaction.error, /pending activity/);
  nonce = 0;
  await act(async () => transaction.clearCancelledRequest());
  assert.equal(transaction.unresolved, false); assert.equal(storage.size, 0); assert.equal(writes, 0);
});
