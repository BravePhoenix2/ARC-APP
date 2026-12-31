import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import ts from "typescript";
import type FactorySetupComponent from "../../components/CollectionFactorySetup";

const require = createRequire(import.meta.url);
const wallet = `0x${"1".repeat(40)}` as const;
const treasury = `0x${"2".repeat(40)}` as const;
const hash = `0x${"a".repeat(64)}` as const;
const storage = new Map<string, string>();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const originalFetch = globalThis.fetch;
let renderer: ReactTestRenderer | undefined;
let writes: Array<Record<string, unknown>>;
let posts: Array<{ url: string; body: { txHash: string } }>;
let unavailable: boolean;
let ready: number;
const tx = { isConnected: true, isWrongNetwork: false, pending: false, hash: null, error: "", client: { getTransactionReceipt: async () => ({ from: wallet, to: null, status: "success" }) },
  setError: (value: string) => { tx.error = value; },
  run: async (action: () => Promise<string>, after: (hash: string) => Promise<void>) => { try { const value = await action(); await after(value); } catch (error) { tx.error = (error as Error).message; } },
};
const deps: Record<string, unknown> = {
  "wagmi": { useWalletClient: () => ({ data: { deployContract: async (request: Record<string, unknown>) => { writes.push(request); return hash; } } }) },
  "@/hooks/useArtiqAccount": { useArtiqAccount: () => ({ authenticated: true, identity: "creator", walletAddress: wallet, headers: { "X-Wallet-Address": wallet }, connectWallet() {}, login() {} }) },
  "@/hooks/useProtocolTransaction": { useProtocolTransaction: () => tx },
  "@/hooks/useTransactionRecovery": require("../../hooks/useTransactionRecovery"),
  "@/components/RegistrationRecovery": require("../../components/RegistrationRecovery"),
  "@/components/TransactionStatus": { default: () => null, __esModule: true },
  "@/lib/arcConfig": { arcChain: { id: 5042002 } },
  "@/lib/contracts/studio-deployments.json": { ArticStudioFactory: { abi: [], bytecode: "0x6000" } },
};
const code = ts.transpileModule(readFileSync(new URL("../../components/CollectionFactorySetup.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
const output = { exports: {} as { default: typeof FactorySetupComponent } };
new Function("require", "module", "exports", code)((name: string) => deps[name] ?? require(name), output, output.exports);
const FactorySetup = output.exports.default;
const props = (itemId = "collection") => ({ itemId, recipient: treasury, feeBps: BigInt(250), surchargeBps: BigInt(200), disabled: false, onReady: async () => { ready++; } });
async function render(itemId = "collection") { await act(async () => { renderer = create(React.createElement(FactorySetup, props(itemId))); }); }
function button(label: string) { const node = renderer!.root.findAllByType("button").find((node) => node.children.includes(label)); assert.ok(node, `Missing button: ${label}`); return node; }
beforeEach(() => {
  storage.clear(); writes = []; posts = []; unavailable = false; ready = 0; tx.error = "";
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
  globalThis.fetch = async (url, options) => {
    posts.push({ url: String(url), body: JSON.parse(String(options?.body)) });
    return unavailable ? Response.json({ error: "Setup verification unavailable" }, { status: 503 }) : Response.json({ factory: treasury });
  };
});
afterEach(async () => {
  await act(async () => renderer?.unmount()); renderer = undefined;
  globalThis.fetch = originalFetch;
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage); else Reflect.deleteProperty(globalThis, "localStorage");
});

test("outdated controls can be enabled with explicit treasury terms and reused for the creator's next collection", async () => {
  await render();
  await act(async () => { await button("Enable collection controls").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 15)); });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].args, [treasury, BigInt(250), BigInt(200)]);
  assert.equal(writes[0].account, wallet);
  assert.deepEqual(posts, [{ url: "/api/items/collection/factory-setup", body: { txHash: hash } }]);
  assert.equal(ready, 1);
  await act(async () => renderer!.unmount()); renderer = undefined;
  await render("next-collection");
  await act(async () => { await button("Enable collection controls").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 15)); });
  assert.equal(writes.length, 1, "a confirmed matching creator setup must not request another deployment");
  assert.equal(posts.at(-1)?.url, "/api/items/next-collection/factory-setup");
  assert.equal(ready, 2);
});

test("failed setup registration preserves the hash and retries verification without another deployment", async () => {
  unavailable = true;
  await render();
  await act(async () => { await button("Enable collection controls").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 15)); });
  assert.equal(writes.length, 1); assert.equal(ready, 0);
  assert.equal(button("Enable collection controls").props.disabled, true);
  assert.equal(renderer!.root.findByProps({ "aria-label": "Factory setup transaction hash" }).props.value, hash);
  unavailable = false;
  await act(async () => { await button("Verify and save factory setup").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 15)); });
  assert.equal(writes.length, 1); assert.equal(ready, 1);
});
