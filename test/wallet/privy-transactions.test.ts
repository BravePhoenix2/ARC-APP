import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import ts from "typescript";
import type { EmbeddedSender, EmbeddedTransaction } from "../../hooks/useEmbeddedTransaction";
import type ProviderType from "../../components/PrivyTransactionProvider";

const require = createRequire(import.meta.url);
const { useEmbeddedTransaction } = require("../../hooks/useEmbeddedTransaction") as typeof import("../../hooks/useEmbeddedTransaction");
const wallet = `0x${"1".repeat(40)}`;
const contract = `0x${"2".repeat(40)}` as const;
const hash = `0x${"a".repeat(64)}`;
const request: EmbeddedTransaction = { to: contract, data: "0x12345678", value: BigInt(1), gas: BigInt(100_000), nonce: 7, chainId: 5042002 };
const account = { identity: "creator-a", authenticated: true, walletAddress: wallet };
let ready = true;
let clientType = "privy";
let signed: Array<{ input: Record<string, unknown>; options: Record<string, unknown> }>;
let switched: number[];
let signTransactionImpl: (input: Record<string, unknown>, options: Record<string, unknown>) => Promise<unknown>;
let broadcastImpl: () => Promise<unknown>;
let value: EmbeddedSender | null;
let renderer: ReactTestRenderer | undefined;
const deps: Record<string, unknown> = {
  "@privy-io/react-auth": { useWallets: () => ({ ready, wallets: [{ walletClientType: clientType, address: wallet, switchChain: async (chainId: number) => { switched.push(chainId); } }] }), useSignTransaction: () => ({ signTransaction: (input: Record<string, unknown>, options: Record<string, unknown>) => { signed.push({ input, options }); return signTransactionImpl(input, options); } }) },
  "wagmi": { useAccount: () => ({ address: wallet }), usePublicClient: () => ({ sendRawTransaction: () => broadcastImpl() }) },
  "@/hooks/useArtiqAccount": { useArtiqAccount: () => ({ ...account }) },
  "@/hooks/useEmbeddedTransaction": require("../../hooks/useEmbeddedTransaction"),
  "@/lib/arcConfig": { arcChain: { id: 5042002 } },
};
const source = readFileSync(new URL("../../components/PrivyTransactionProvider.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const output = { exports: {} as { default: typeof ProviderType } };
new Function("require", "module", "exports", code)((name: string) => deps[name] ?? require(name), output, output.exports);
function Consumer() { value = useEmbeddedTransaction(); return null; }
function Harness() { return React.createElement(output.exports.default, null, React.createElement(Consumer)); }
beforeEach(() => { ready = true; clientType = "privy"; signed = []; switched = []; signTransactionImpl = async () => ({ signature: `0x${"b".repeat(130)}` }); broadcastImpl = async () => hash; account.identity = "creator-a"; account.authenticated = true; account.walletAddress = wallet; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; });

test("Privy signs the exact Arc envelope and the Arc RPC broadcasts it", async () => {
  await act(async () => { renderer = create(React.createElement(Harness)); });
  assert.equal(await value!.send(request, wallet), hash);
  assert.deepEqual(switched, [5042002]);
  assert.deepEqual(signed, [{ input: { from: wallet, to: contract, data: request.data, value: request.value, nonce: 7, gasLimit: request.gas, chainId: 5042002 }, options: { address: wallet, uiOptions: { showWalletUIs: true, description: "Approve this Artic transaction on Arc Testnet.", buttonText: "Approve transaction" } } }]);
});

test("accepts a signed transaction response before broadcasting", async () => {
  signTransactionImpl = async () => ({ signature: `0x${"c".repeat(130)}` });
  await act(async () => { renderer = create(React.createElement(Harness)); });
  assert.equal(await value!.send(request, wallet), hash);
});

test("a stale Privy sender cannot sign after the account changes", async () => {
  await act(async () => { renderer = create(React.createElement(Harness)); });
  const stale = value!;
  account.identity = "creator-b";
  await act(async () => renderer!.update(React.createElement(Harness)));
  await assert.rejects(stale.send(request, wallet), /account or wallet changed/);
  assert.equal(signed.length, 0);
});

test("unverified wallets and an incorrect chain cannot open a signing request", async () => {
  account.walletAddress = `0x${"3".repeat(40)}`;
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await assert.rejects(value!.send(request, wallet), /verify this Privy wallet/);
  account.walletAddress = wallet;
  await act(async () => renderer!.update(React.createElement(Harness)));
  await assert.rejects(value!.send({ ...request, chainId: 1 }, wallet), /Arc Testnet/);
  assert.equal(signed.length, 0);
});
