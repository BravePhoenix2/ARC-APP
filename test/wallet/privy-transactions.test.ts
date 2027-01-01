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
const request: EmbeddedTransaction = { to: contract, data: "0x12345678", value: BigInt(1), gas: BigInt(100_000), chainId: 5042002 };
const account = { identity: "creator-a", authenticated: true, walletAddress: wallet };
let ready = true;
let clientType = "privy";
let sent: Array<{ input: Record<string, unknown>; options: Record<string, unknown> }>;
let switched: number[];
let modalOpen = false;
let sendTransactionImpl: (input: Record<string, unknown>, options: Record<string, unknown>) => Promise<unknown>;
let value: EmbeddedSender | null;
let renderer: ReactTestRenderer | undefined;
const deps: Record<string, unknown> = {
  "@privy-io/react-auth": { useModalStatus: () => ({ isOpen: modalOpen }), useWallets: () => ({ ready, wallets: [{ walletClientType: clientType, address: wallet, switchChain: async (chainId: number) => { switched.push(chainId); } }] }), useSendTransaction: () => ({ sendTransaction: (input: Record<string, unknown>, options: Record<string, unknown>) => { sent.push({ input, options }); return sendTransactionImpl(input, options); } }) },
  "wagmi": { useAccount: () => ({ address: wallet }) },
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
beforeEach(() => { ready = true; clientType = "privy"; sent = []; switched = []; modalOpen = false; sendTransactionImpl = async () => ({ hash }); account.identity = "creator-a"; account.authenticated = true; account.walletAddress = wallet; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; });

test("the native Privy prompt pins Arc, the selected wallet, the exact payment and visible cancellation", async () => {
  await act(async () => { renderer = create(React.createElement(Harness)); });
  assert.equal(await value!.send(request, wallet), hash);
  assert.deepEqual(switched, [5042002]);
  assert.deepEqual(sent, [{ input: { from: wallet, to: contract, data: request.data, value: request.value, chainId: 5042002 }, options: { address: wallet, uiOptions: { showWalletUIs: true, description: "Review this Artic transaction on Arc Testnet.", buttonText: "Confirm transaction" } } }]);
});

test("accepts a transaction hash wrapped by the Privy transaction response", async () => {
  sendTransactionImpl = async () => ({ hash });
  await act(async () => { renderer = create(React.createElement(Harness)); });
  assert.equal(await value!.send(request, wallet), hash);
});

test("a stale Privy sender cannot sign after the account changes", async () => {
  await act(async () => { renderer = create(React.createElement(Harness)); });
  const stale = value!;
  account.identity = "creator-b";
  await act(async () => renderer!.update(React.createElement(Harness)));
  await assert.rejects(stale.send(request, wallet), /account or wallet changed/);
  assert.equal(sent.length, 0);
});

test("unverified wallets and an incorrect chain cannot open a signing request", async () => {
  account.walletAddress = `0x${"3".repeat(40)}`;
  await act(async () => { renderer = create(React.createElement(Harness)); });
  await assert.rejects(value!.send(request, wallet), /verify this Privy wallet/);
  account.walletAddress = wallet;
  await act(async () => renderer!.update(React.createElement(Harness)));
  await assert.rejects(value!.send({ ...request, chainId: 1 }, wallet), /Arc Testnet/);
  assert.equal(sent.length, 0);
});

test("a Privy sheet that closes without settling releases the caller instead of leaving the page blocked", async () => {
  let settle!: (value: unknown) => void;
  sendTransactionImpl = async () => new Promise((resolve) => { settle = resolve; });
  await act(async () => { renderer = create(React.createElement(Harness)); });
  const pending = value!.send(request, wallet);
  await new Promise((resolve) => setTimeout(resolve, 120));
  modalOpen = true;
  await act(async () => renderer!.update(React.createElement(Harness)));
  await new Promise((resolve) => setTimeout(resolve, 120));
  modalOpen = false;
  await act(async () => renderer!.update(React.createElement(Harness)));
  await assert.rejects(pending, /closed the approval window/);
  settle(hash);
});
