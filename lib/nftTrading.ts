import { parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import { collectionAbi, factoryAbi, protocol } from "@/lib/protocol";

export const nftMarketAbi = parseAbi([
  "function tradingOpen(address nft) view returns (bool)",
  "function collectionCounts(address nft) view returns (uint256 listingCount,uint256 offerCount,uint256 saleCount)",
  "function collectionListings(address nft,uint256 offset,uint256 limit) view returns ((uint256 id,address nft,uint256 tokenId,address seller,uint256 quantity,uint256 unitPrice,bool active)[])",
  "function collectionOffers(address nft,uint256 offset,uint256 limit) view returns ((uint256 id,address nft,uint256 tokenId,address buyer,uint256 quantity,uint256 unitPrice,uint64 expiresAt,bool active)[])",
  "function collectionSales(address nft,uint256 offset,uint256 limit) view returns ((uint256 tokenId,address seller,address buyer,uint256 quantity,uint256 unitPrice,uint64 soldAt)[])",
  "function listingAvailable(uint256 id) view returns (bool)",
  "function pendingReturns(address account) view returns (uint256)",
  "function totalVolume(address nft) view returns (uint256)",
  "function listNft(address nft,uint256 tokenId,uint256 quantity,uint256 unitPrice) returns (uint256)",
  "function updateListing(uint256 id,uint256 unitPrice)",
  "function cancelListing(uint256 id)",
  "function buyNft(uint256 id) payable",
  "function makeOffer(address nft,uint256 tokenId,uint256 quantity,uint256 unitPrice,uint64 expiresAt) payable returns (uint256)",
  "function cancelOffer(uint256 id)",
  "function acceptOffer(uint256 id)",
  "function withdraw(address receiver)",
]);
export const tradingTokenAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function balanceOf(address owner,uint256 tokenId) view returns (uint256)",
  "function getApproved(uint256 tokenId) view returns (address)",
  "function isApprovedForAll(address owner,address operator) view returns (bool)",
  "function approve(address operator,uint256 tokenId)",
  "function setApprovalForAll(address operator,bool approved)",
]);
export const TRADING_PAGE_SIZE = BigInt(50);
export type TradingClient = Pick<PublicClient, "readContract" | "getBlock" | "multicall">;
/** Older collections lack enumerable ownership; bound each ownership scan to 48 token IDs. */
export async function ownedTradingTokens(client: TradingClient, nft: Address, wallet: Address, edition: boolean, page: number) {
  const block = await client.getBlock();
  if (block.number === null) throw new Error("Token ownership is not available yet.");
  if (edition) {
    const balance = await client.readContract({ address: nft, abi: tradingTokenAbi, functionName: "balanceOf", args: [wallet, BigInt(1)], blockNumber: block.number });
    return { ids: balance > BigInt(0) ? [BigInt(1)] : [], start: BigInt(1), end: BigInt(1), hasMore: false };
  }
  const count = await client.readContract({ address: nft, abi: collectionAbi, functionName: "totalMinted", blockNumber: block.number });
  const start = BigInt(page * 48 + 1);
  const end = count < start + BigInt(47) ? count : start + BigInt(47);
  const ids: bigint[] = [];
  for (let id = start; id <= end; id++) ids.push(id);
  const owners = ids.length ? await client.multicall({ deployless: true, blockNumber: block.number, allowFailure: true, contracts: ids.map((id) => ({ address: nft, abi: tradingTokenAbi, functionName: "ownerOf" as const, args: [id] as const })) }) : [];
  if (owners.some((result) => result.status === "failure")) throw new Error("Some token owners could not be checked. Refresh to retry.");
  return { ids: ids.filter((_, index) => owners[index]?.status === "success" && String(owners[index].result).toLowerCase() === wallet.toLowerCase()), start, end, hasMore: end < count };
}

export async function collectionNftMarket(client: Pick<PublicClient, "readContract">, registry: Address): Promise<Address | null> {
  for (const factory of new Set([registry, protocol.factory].filter((value): value is Address => !!value))) {
    const market = await client.readContract({ address: factory, abi: factoryAbi, functionName: "nftMarket" }).catch(() => null);
    if (market && market !== zeroAddress) return market;
  }
  return null;
}

/** Price statistics use verified on-chain sales; asks are labelled for the loaded page. */
export async function loadNftTrading(client: TradingClient, market: Address, nft: Address, wallet: Address | undefined, page: number) {
  const block = await client.getBlock();
  if (block.number === null) throw new Error("Trading state is not available yet.");
  const read = { address: market, abi: nftMarketAbi, blockNumber: block.number } as const;
  const [open, counts, volume, credit] = await Promise.all([
    client.readContract({ ...read, functionName: "tradingOpen", args: [nft] }),
    client.readContract({ ...read, functionName: "collectionCounts", args: [nft] }),
    client.readContract({ ...read, functionName: "totalVolume", args: [nft] }),
    wallet ? client.readContract({ ...read, functionName: "pendingReturns", args: [wallet] }) : BigInt(0),
  ]);
  const offset = (count: bigint, size = TRADING_PAGE_SIZE) => count > BigInt(page + 1) * size ? count - BigInt(page + 1) * size : BigInt(0);
  const limit = (count: bigint) => count > BigInt(page) * TRADING_PAGE_SIZE ? (count - BigInt(page) * TRADING_PAGE_SIZE < TRADING_PAGE_SIZE ? count - BigInt(page) * TRADING_PAGE_SIZE : TRADING_PAGE_SIZE) : BigInt(0);
  const [listingRows, offerRows, sales] = await Promise.all([
    client.readContract({ ...read, functionName: "collectionListings", args: [nft, offset(counts[0]), limit(counts[0])] }),
    client.readContract({ ...read, functionName: "collectionOffers", args: [nft, offset(counts[1]), limit(counts[1])] }),
    client.readContract({ ...read, functionName: "collectionSales", args: [nft, counts[2] > BigInt(10) ? counts[2] - BigInt(10) : BigInt(0), BigInt(10)] }),
  ]);
  const availability = listingRows.length ? await client.multicall({ deployless: true, blockNumber: block.number, allowFailure: true, contracts: listingRows.map((row) => ({ address: market, abi: nftMarketAbi, functionName: "listingAvailable" as const, args: [row.id] as const })) }) : [];
  const listings = [...listingRows].filter((row, index) => row.active && availability[index]?.status === "success" && availability[index].result === true).reverse();
  const offers = [...offerRows].filter((row) => row.active && row.expiresAt > block.timestamp).reverse();
  const ownListings = [...listingRows].filter((row) => row.active && row.seller.toLowerCase() === wallet?.toLowerCase()).reverse();
  const refundableOffers = [...offerRows].filter((row) => row.active && row.expiresAt <= block.timestamp && row.buyer.toLowerCase() === wallet?.toLowerCase()).reverse();
  return { open, counts, listings, ownListings, offers, refundableOffers, sales: [...sales].reverse(), credit, volume,
    lowestAsk: listings.reduce<bigint | null>((price, row) => price === null || row.unitPrice < price ? row.unitPrice : price, null),
    hasOlder: counts[0] > BigInt(page + 1) * TRADING_PAGE_SIZE || counts[1] > BigInt(page + 1) * TRADING_PAGE_SIZE,
  };
}
