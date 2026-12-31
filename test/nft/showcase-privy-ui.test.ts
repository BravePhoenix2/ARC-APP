import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import ts from "typescript";
import { showcaseFeeTransaction } from "../../lib/showcaseActivation";
import { privyShowcaseTransaction, submitPrivyShowcaseStep, type ShowcaseStep, type ShowcaseWalletState } from "../../lib/showcaseWalletClient";
import type Component from "../../components/PrivyShowcaseActivation";

const owner = `0x${"1".repeat(40)}` as const;
const recipient = `0x${"2".repeat(40)}` as const;
const hash = `0x${"a".repeat(64)}`;
const transaction = showcaseFeeTransaction(owner, recipient, "seed-nft-after-hours");
const step: ShowcaseStep = { kind: "sign", key: "fee:seed-nft-after-hours", label: "Pay 2 test USDC", transaction };
const state: ShowcaseWalletState = { chainId: 5042002, recipient, creationFee: "2", origin: "https://articmarketplace.xyz", privyAppId: "public-app", items: [{ id: "seed-nft-after-hours", title: "After Hours Society", kind: "MEMBERSHIP", price: 20, supply: 150, walletLimit: 5 }] };

test("Privy signs the exact Arc transaction with the selected embedded wallet and visible approval UI", async () => {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []; const writes: unknown[] = [];
  const result = await submitPrivyShowcaseStep({ step, wallet: owner, assertIdentity() {}, api: async (path, body) => { calls.push({ path, body }); }, send: async (tx, options) => { writes.push([tx, options]); return { hash }; } });
  assert.equal(result, hash); assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], [privyShowcaseTransaction(transaction, owner), { address: owner, uiOptions: { showWalletUIs: true, description: step.label, buttonText: "Approve collection setup" } }]);
  assert.deepEqual(calls.map((call) => call.path), ["request", "submitted"]);
});

test("uncertain Privy failures retain the saved request, while explicit rejection allows a retry", async () => {
  for (const rejected of [false, true]) {
    const calls: string[] = []; let uncertain = 0;
    await assert.rejects(submitPrivyShowcaseStep({ step, wallet: owner, assertIdentity() {}, api: async (path) => { calls.push(path); }, send: async () => { throw Object.assign(new Error("Privy request failed"), { code: rejected ? 4001 : -32603 }); }, onUncertain: () => { uncertain++; } }));
    assert.deepEqual(calls, rejected ? ["request", "rejected"] : ["request"]); assert.equal(uncertain, rejected ? 0 : 1);
  }
});

test("account changes during preflight prevent signing and release only a request that never reached Privy", async () => {
  const calls: string[] = []; let checks = 0; let writes = 0;
  await assert.rejects(submitPrivyShowcaseStep({ step, wallet: owner, assertIdentity() { if (++checks === 2) throw new Error("Account changed"); }, api: async (path) => { calls.push(path); }, send: async () => { writes++; return { hash }; } }), /Account changed/);
  assert.equal(writes, 0); assert.deepEqual(calls, ["request", "rejected"]);
  assert.throws(() => privyShowcaseTransaction(transaction, recipient), /does not match/);
  assert.throws(() => privyShowcaseTransaction({ ...transaction, chainId: "0x1" }, owner), /Arc Testnet/);
});

const require = createRequire(import.meta.url);
let renderer: ReactTestRenderer | undefined;
let authenticated: boolean;
let logins: unknown[];
let created: number;
let requests: Array<{ path: string; body?: Record<string, unknown> }>;
let writes: unknown[];
let available: Array<{ address: string; walletClientType: string; switchChain: () => Promise<void> }>;
let nextCount: number;
const user = { id: "did:privy:operator", email: { address: "operator@example.com" }, linkedAccounts: [{ type: "wallet", chainType: "ethereum", address: owner }, { type: "wallet", chainType: "ethereum", address: recipient }] };
const deps: Record<string, unknown> = {
  "@privy-io/react-auth": {
    getIdentityToken: async () => "signed-privy-identity-token",
    useIdentityToken: () => ({ identityToken: "observed-privy-identity-token" }),
    usePrivy: () => ({ ready: true, authenticated, user: authenticated ? user : null, login: (options: unknown) => { logins.push(options); }, logout: async () => {}, getAccessToken: async () => "verified-privy-access-token" }),
    useWallets: () => ({ ready: true, wallets: available }),
    useCreateWallet: () => ({ createWallet: async () => { created++; } }),
    useSendTransaction: () => ({ sendTransaction: async (tx: unknown, options: unknown) => { writes.push([tx, options]); return { hash }; } }),
  },
  "@/lib/showcaseWalletClient": require("../../lib/showcaseWalletClient"),
};
const code = ts.transpileModule(readFileSync(new URL("../../components/PrivyShowcaseActivation.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
const output = { exports: {} as { default: typeof Component } };
new Function("require", "module", "exports", code)((name: string) => deps[name] ?? require(name), output, output.exports);
const Activation = output.exports.default;
const api = async (path: string, body?: Record<string, unknown>) => { requests.push({ path, body }); if (path === "next") return nextCount++ === 0 ? step : { kind: "complete", label: "All collections live" }; return { ...state, owner, items: state.items.map((item) => ({ ...item, address: nextCount > 1 ? recipient : null })) }; };
async function render() { await act(async () => { renderer = create(React.createElement(Activation, { initial: state, api })); }); }
function button(label: string) { const match = renderer!.root.findAllByType("button").find((node) => node.children.includes(label)); assert.ok(match, label); return match; }
beforeEach(() => { authenticated = true; logins = []; created = 0; requests = []; writes = []; nextCount = 0; available = [{ address: recipient, walletClientType: "metamask", switchChain: async () => {} }, { address: owner, walletClientType: "privy", switchChain: async () => {} }]; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; });

test("sign-in opens Privy email authentication without an injected wallet", async () => {
  authenticated = false; await render(); await act(async () => button("Sign in with Privy").props.onClick());
  assert.deepEqual(logins, [{ loginMethods: ["email"] }]); assert.equal(writes.length, 0);
});

test("the activation screen offers embedded Privy wallets and routes approvals through Privy", async () => {
  await render(); assert.equal(renderer!.root.findAllByType("option").length, 1); assert.equal(renderer!.root.findByType("option").props.value, owner);
  await act(async () => button("Use this Privy wallet").props.onClick());
  assert.deepEqual(requests[0], { path: "connect", body: { wallet: owner, accessToken: "verified-privy-access-token", identityToken: "signed-privy-identity-token" } });
  await act(async () => renderer!.root.findByType("input").props.onChange({ target: { checked: true } }));
  await act(async () => button("Create collections and open minting").props.onClick());
  assert.equal(writes.length, 1); assert.match(JSON.stringify(renderer!.toJSON()), /All eight collections are live/);
});

test("an account without an embedded wallet can create its Privy wallet", async () => {
  available = []; await render(); await act(async () => button("Create Privy wallet").props.onClick()); assert.equal(created, 1); assert.equal(writes.length, 0);
});

test("a restored Privy sign-in verifies once without starting any wallet transaction", async () => {
  await act(async () => { renderer = create(React.createElement(Activation, { initial: state, api, autoVerify: true })); });
  assert.equal(requests.filter((request) => request.path === "connect").length, 1);
  assert.equal(writes.length, 0);
  assert.match(JSON.stringify(renderer!.toJSON()), /Privy wallet verified/);
});
