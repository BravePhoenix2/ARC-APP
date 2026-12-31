import assert from "node:assert/strict";
import { test } from "node:test";
import { loadNftTrading, collectionNftMarket, ownedTradingTokens, type TradingClient } from "../../lib/nftTrading";
import type { Address } from "viem";

const nft = `0x${"1".repeat(40)}` as Address;
const market = `0x${"2".repeat(40)}` as Address;
const wallet = `0x${"3".repeat(40)}` as Address;
const buyer = `0x${"4".repeat(40)}` as Address;

test("trading reads one block, excludes stale asks and preserves seller cancellation and expired-offer recovery", async () => {
  const listing = { id: BigInt(1), nft, tokenId: BigInt(1), seller: wallet, quantity: BigInt(1), unitPrice: BigInt(10), active: true };
  const offer = { id: BigInt(1), nft, tokenId: BigInt(1), buyer, quantity: BigInt(1), unitPrice: BigInt(8), expiresAt: BigInt(200), active: true };
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    getBlock: async () => ({ number: BigInt(42), timestamp: BigInt(100) }),
    readContract: async (request: Record<string, unknown>) => {
      calls.push(request); assert.equal(request.blockNumber, BigInt(42));
      switch (request.functionName) {
        case "tradingOpen": return true;
        case "collectionCounts": return [BigInt(2), BigInt(2), BigInt(1)];
        case "totalVolume": return BigInt(12);
        case "pendingReturns": return BigInt(5);
        case "collectionListings": return [listing, { ...listing, id: BigInt(2), unitPrice: BigInt(15), seller: buyer }];
        case "collectionOffers": return [offer, { ...offer, id: BigInt(2), buyer: wallet, expiresAt: BigInt(90) }];
        case "collectionSales": return [{ tokenId: BigInt(1), unitPrice: BigInt(12), soldAt: BigInt(80), seller: wallet, buyer, quantity: BigInt(1) }];
        default: throw new Error("Unexpected RPC method");
      }
    },
    multicall: async (request: Record<string, unknown>) => {
      assert.equal(request.deployless, true, "Arc needs deployless reads rather than an unconfigured Multicall address");
      assert.equal(request.blockNumber, BigInt(42));
      return [{ status: "success", result: false }, { status: "success", result: true }];
    },
  } as unknown as TradingClient;
  const result = await loadNftTrading(client, market, nft, wallet, 0);
  assert.equal(result.lowestAsk, BigInt(15), "a stale cheap listing cannot advertise a false asking price");
  assert.deepEqual(result.listings.map((row) => row.id), [BigInt(2)]);
  assert.deepEqual(result.ownListings.map((row) => row.id), [BigInt(1)], "the owner can cancel a stale listing");
  assert.deepEqual(result.offers.map((row) => row.id), [BigInt(1)]);
  assert.deepEqual(result.refundableOffers.map((row) => row.id), [BigInt(2)]);
  assert.equal(result.sales[0].unitPrice, BigInt(12));
  assert.equal(result.credit, BigInt(5));
  assert.equal(result.volume, BigInt(12));
  assert.equal(result.hasOlder, false);
});

test("trading pages bound chain reads and request only the remaining older rows", async () => {
  const client = {
    getBlock: async () => ({ number: BigInt(42), timestamp: BigInt(100) }),
    readContract: async ({ functionName, args }: { functionName: string; args: bigint[] }) => {
      if (functionName === "collectionCounts") return [BigInt(60), BigInt(0), BigInt(0)];
      if (functionName === "tradingOpen") return true;
      if (functionName === "totalVolume") return BigInt(0);
      if (functionName === "collectionListings") assert.deepEqual(args.slice(1), [BigInt(0), BigInt(10)]);
      return [];
    },
    multicall: async () => { throw new Error("Empty listing pages must not request ownership calls"); },
  } as unknown as TradingClient;
  const result = await loadNftTrading(client, market, nft, undefined, 1);
  assert.equal(result.hasOlder, false);
  assert.equal(result.lowestAsk, null);
});

test("the market address comes from a factory getter", async () => {
  const client = { readContract: async ({ functionName }: { functionName: string }) => { assert.equal(functionName, "nftMarket"); return market; } } as unknown as TradingClient;
  assert.equal(await collectionNftMarket(client, nft), market);
});

test("the holder's NFT picker reads bounded token ranges and excludes NFTs now owned by another wallet", async () => {
  const client = {
    getBlock: async () => ({ number: BigInt(9) }),
    readContract: async ({ functionName }: { functionName: string }) => { assert.equal(functionName, "totalMinted"); return BigInt(100); },
    multicall: async ({ contracts, deployless, blockNumber }: { contracts: Array<{ args: bigint[] }>; deployless: boolean; blockNumber: bigint }) => {
      assert.equal(deployless, true); assert.equal(blockNumber, BigInt(9));
      assert.equal(contracts.length, 48);
      assert.equal(contracts[0].args[0], BigInt(49));
      assert.equal(contracts.at(-1)!.args[0], BigInt(96));
      return contracts.map(({ args }) => ({ status: "success", result: args[0] === BigInt(54) ? wallet : buyer }));
    },
  } as unknown as TradingClient;
  const owned = await ownedTradingTokens(client, nft, wallet, false, 1);
  assert.deepEqual(owned.ids, [BigInt(54)]);
  assert.equal(owned.hasMore, true);
});
