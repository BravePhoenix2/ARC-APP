import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import ts from "typescript";
import type NftTradingComponent from "../../components/NftTrading";
import type { loadNftTrading } from "../../lib/nftTrading";
import { usdcAmount } from "../../lib/protocol";

const require = createRequire(import.meta.url);
const nft = `0x${"1".repeat(40)}` as const;
const market = `0x${"2".repeat(40)}` as const;
const wallet = `0x${"3".repeat(40)}` as const;
const buyer = `0x${"4".repeat(40)}` as const;
const hash = `0x${"a".repeat(64)}`;
type Book = Awaited<ReturnType<typeof loadNftTrading>>;
let book: Book;
let token: { owner: string; balance: bigint; approved: boolean };
let renderer: ReactTestRenderer | undefined;
let writes: Array<Record<string, unknown>>;
let refreshes: number;
const account = { authenticated: true, walletAddress: wallet as string, login() {}, connectWallet() {} };
const tx = { address: wallet, isConnected: true, isWrongNetwork: false, pending: false, error: "", hash: null, client: { getBlock: async () => ({ timestamp: BigInt(1000) }) },
  setError: (value: string) => { tx.error = value; }, switchToArc: async () => {}, refetchBalance: async () => {},
  run: async (action: (write: (request: Record<string, unknown>) => Promise<string>) => Promise<string>, after?: () => Promise<void>) => {
    try { await action(async (request) => { writes.push(request); return hash; }); await after?.(); } catch (error) { tx.error = (error as Error).message; }
  },
};
const noop = () => null;
const deps: Record<string, unknown> = {
  "@/hooks/useProtocolTransaction": { useProtocolTransaction: () => tx },
  "@/hooks/useArtiqAccount": { useArtiqAccount: () => account },
  "@/hooks/usePlatformFees": { usePlatformFees: () => ({ data: { bps: BigInt(250), recipient: buyer, legacy: false }, isError: false }) },
  "@/components/PlatformFeeBreakdown": { default: noop, __esModule: true },
  "@/components/TransactionStatus": { default: noop, __esModule: true },
  "@/lib/nftTrading": require("../../lib/nftTrading"),
  "@/lib/protocol": require("../../lib/protocol"),
  "@/lib/arcConfig": { arcChain: { id: 5042002 } },
  "@tanstack/react-query": { useQuery: ({ queryKey }: { queryKey: string[] }) => ({ data: queryKey[0] === "nft-market" ? market : queryKey[0] === "nft-trading" ? book : queryKey[0] === "trading-owned-tokens" ? { ids: token.balance > BigInt(0) ? [BigInt(1)] : [], start: BigInt(1), end: BigInt(1), hasMore: false } : token, isError: false, isPending: false, refetch: async () => { refreshes++; } }) },
};
const code = ts.transpileModule(readFileSync(new URL("../../components/NftTrading.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
const output = { exports: {} as { default: typeof NftTradingComponent } };
new Function("require", "module", "exports", code)((name: string) => deps[name] ?? require(name), output, output.exports);
const Trading = output.exports.default;
async function render(kind = "COLLECTIBLE") { await act(async () => { renderer = create(React.createElement(Trading, { nft, registry: nft, kind, mintPrice: 25 })); }); }
function button(label: string) { const node = renderer!.root.findAllByType("button").find((node) => node.children.filter((child) => typeof child === "string").join("") === label); assert.ok(node, `Missing button: ${label}`); return node; }
const text = () => JSON.stringify(renderer!.toJSON());
async function enterPrice(value: string) { await act(async () => renderer!.root.findByProps({ "aria-label": "Resale price in USDC" }).props.onChange({ target: { value } })); }
async function submit() { await act(async () => { renderer!.root.findByProps({ "aria-label": "List NFT or make offer" }).props.onSubmit({ preventDefault() {} }); await new Promise((resolve) => setTimeout(resolve, 0)); }); }
beforeEach(() => {
  book = { open: true, counts: [BigInt(0), BigInt(0), BigInt(0)], listings: [], ownListings: [], offers: [], refundableOffers: [], sales: [], credit: BigInt(0), volume: BigInt(0), lowestAsk: null, hasOlder: false };
  token = { owner: wallet, balance: BigInt(1), approved: true };
  writes = []; refreshes = 0; tx.error = ""; tx.pending = false;
  account.authenticated = true; account.walletAddress = wallet;
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; });

test("live trading is gated on mint end and soulbound NFTs cannot be listed", async () => {
  book.open = false;
  await render();
  assert.equal(renderer!.root.findAllByType("form").length, 0);
  assert.match(text(), /Trading opens when the collection sells out/);
  await act(async () => renderer!.unmount()); renderer = undefined;
  await render("SOULBOUND");
  assert.equal(renderer!.root.findAllByType("form").length, 0);
  assert.match(text(), /cannot be listed, sold or transferred/);
});

test("holders approve first, then list at their own asking price rather than the mint price", async () => {
  token.approved = false;
  await render(); await enterPrice("37.5"); await submit();
  assert.equal(writes[0].functionName, "approve");
  assert.deepEqual(writes[0].args, [market, BigInt(1)]);
  assert.equal(writes[0].value, undefined);
  token.approved = true;
  await act(async () => renderer!.update(React.createElement(Trading, { nft, registry: nft, kind: "COLLECTIBLE", mintPrice: 25 })));
  await submit();
  assert.equal(writes[1].functionName, "listNft");
  assert.deepEqual(writes[1].args, [nft, BigInt(1), BigInt(1), usdcAmount("37.5")]);
  assert.equal(writes[1].value, undefined);
  assert.ok(refreshes >= 2);
});

test("buyers fund an offer with exactly the requested USDC price and a chain-based expiry", async () => {
  token.balance = BigInt(0); token.owner = buyer;
  await render();
  await act(async () => button("Make an offer").props.onClick());
  await enterPrice("12.345678"); await submit();
  assert.equal(writes[0].functionName, "makeOffer");
  assert.equal(writes[0].value, usdcAmount("12.345678"));
  assert.deepEqual(writes[0].args, [nft, BigInt(1), BigInt(1), usdcAmount("12.345678"), BigInt(1000 + 168 * 3600)]);
});

test("a holder accepts a funded offer without sending another payment", async () => {
  book.offers = [{ id: BigInt(7), nft, tokenId: BigInt(1), buyer, quantity: BigInt(1), unitPrice: usdcAmount("40"), expiresAt: BigInt(9999999999), active: true }];
  await render();
  await act(async () => { button("Accept offer").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(writes[0].functionName, "acceptOffer");
  assert.deepEqual(writes[0].args, [BigInt(7)]);
  assert.equal(writes[0].value, undefined);
});

test("buyers pay a listing's current price and withdraw credits separately", async () => {
  book.listings = [{ id: BigInt(4), nft, tokenId: BigInt(1), seller: buyer, quantity: BigInt(2), unitPrice: usdcAmount("30"), active: true }];
  book.credit = usdcAmount("5");
  await render("EDITION");
  await act(async () => { button("Buy NFT").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(writes[0].functionName, "buyNft"); assert.equal(writes[0].value, usdcAmount("60"));
  await act(async () => { button("Withdraw 5 USDC sale proceeds / refunds").props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(writes[1].functionName, "withdraw"); assert.deepEqual(writes[1].args, [wallet]);
});
