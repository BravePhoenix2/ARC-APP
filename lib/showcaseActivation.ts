import { encodeDeployData, encodeFunctionData, getAddress, parseAbi, parseEventLogs, toHex, type Abi, type Address, type Hash, type Hex, type PublicClient } from "viem";
import { showcaseItems } from "../prisma/seedCatalog";
import { COLLECTION_CREATION_FEE, collectionAbi, factoryAbi, platformFeeAbi, usdcAmount } from "./protocol";
import { collectionCreationFeeData } from "./collectionCreationFee";
import artifacts from "./contracts/studio-deployments.json";

export const showcaseNftIds = showcaseItems.filter((item) => item.type === "NFT").map((item) => item.id);
export type ShowcaseActivationItem = {
  id: string; itemType: string; title: string; symbol: string | null; nftKind: string | null;
  description: string | null; imageUrl: string | null; creatorId: string; contractAddress: string | null;
  imageCount: number; maxSupply: number | null; maxPerWallet: number | null;
  mintPriceUsdc: number | null; royaltyBps: number | null; metadataUri: string | null;
  mintStartTime: Date | string | null; mintedCount: number | null;
};
export type ActivationTransaction = { from: Address; to?: Address; data: Hex; value: Hex; chainId: Hex };
const chainId = 5042002;
const registryAbi = parseAbi(["function collectionCreator(address) view returns (address)", "function royaltyInfo(uint256,uint256) view returns (address,uint256)", "function name() view returns (string)", "function symbol() view returns (string)"]);

/** Only the eight undeployed project samples can enter this administrative flow. */
export function showcaseCollectionPlan(item: ShowcaseActivationItem, origin: string) {
  if (!showcaseNftIds.includes(item.id) || item.itemType !== "NFT") throw new Error("Only the eight added NFT showcase collections can be activated here.");
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.origin !== origin) throw new Error("Use the permanent HTTPS application origin.");
  if (!item.symbol || !item.maxSupply || item.maxSupply < 1 || item.maxSupply > 1_000_000 || !item.nftKind || !["COLLECTIBLE", "EDITION", "MEMBERSHIP", "SOULBOUND"].includes(item.nftKind)) throw new Error("The showcase collection settings are incomplete.");
  if (item.imageCount > 1 && (item.nftKind === "EDITION" || item.imageCount !== item.maxSupply)) throw new Error("Each numbered NFT must retain its own image and metadata.");
  if (item.mintStartTime || item.metadataUri) throw new Error("Review the collection's custom schedule or metadata before activating it.");
  const maxPerWallet = Math.min(item.maxPerWallet || 5, item.maxSupply);
  const uri = `${origin}/api/items/${encodeURIComponent(item.id)}/metadata${item.imageCount > 1 ? "/" : ""}`;
  const price = usdcAmount(String(item.mintPriceUsdc ?? 0), true);
  const args = [item.title, item.symbol, uri, price, BigInt(0), BigInt(item.maxSupply), BigInt(maxPerWallet), BigInt(item.royaltyBps ?? 0)] as const;
  const data = item.nftKind === "EDITION"
    ? encodeFunctionData({ abi: factoryAbi, functionName: "createEdition", args })
    : encodeFunctionData({ abi: factoryAbi, functionName: "create721", args: [...args, item.nftKind === "SOULBOUND"] });
  return { data, uri, maxPerWallet, price, supply: item.maxSupply };
}

export function showcaseFactoryTransaction(owner: Address, recipient: Address): ActivationTransaction {
  return { from: owner, data: encodeDeployData({ abi: artifacts.ArticStudioFactory.abi as Abi, bytecode: artifacts.ArticStudioFactory.bytecode as Hex, args: [recipient, BigInt(250), BigInt(200)] }), value: "0x0", chainId: toHex(chainId) };
}
export function showcaseFeeTransaction(owner: Address, recipient: Address, itemId: string): ActivationTransaction {
  if (!showcaseNftIds.includes(itemId)) throw new Error("Unknown showcase collection.");
  return { from: owner, to: recipient, data: collectionCreationFeeData(itemId), value: toHex(COLLECTION_CREATION_FEE), chainId: toHex(chainId) };
}
export function showcaseMintTransaction(owner: Address, factory: Address, item: ShowcaseActivationItem, origin: string): ActivationTransaction {
  if (item.contractAddress || item.mintedCount) throw new Error("An existing collection must never be deployed again.");
  return { from: owner, to: factory, data: showcaseCollectionPlan(item, origin).data, value: "0x0", chainId: toHex(chainId) };
}

/** Verify the exact signed payload, successful receipt and chain before changing the catalog. */
export async function verifiedShowcaseTransaction(client: PublicClient, hash: Hash, expected: ActivationTransaction) {
  if (await client.getChainId() !== chainId) throw new Error("Use Arc Testnet only.");
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  if (receipt.status !== "success") throw new Error("The transaction reverted. No collection was activated.");
  if (tx.hash.toLowerCase() !== hash.toLowerCase() || receipt.transactionHash.toLowerCase() !== hash.toLowerCase() || tx.from.toLowerCase() !== expected.from.toLowerCase() || receipt.from.toLowerCase() !== expected.from.toLowerCase() ||
      (tx.to?.toLowerCase() ?? null) !== (expected.to?.toLowerCase() ?? null) || (receipt.to?.toLowerCase() ?? null) !== (expected.to?.toLowerCase() ?? null) || tx.value !== BigInt(expected.value) || tx.input.toLowerCase() !== expected.data.toLowerCase() || (tx.chainId != null && tx.chainId !== chainId)) throw new Error("The signed transaction does not match the displayed collection setup.");
  return receipt;
}

export async function verifyShowcaseFactory(client: PublicClient, hash: Hash, owner: Address, recipient: Address) {
  const receipt = await verifiedShowcaseTransaction(client, hash, showcaseFactoryTransaction(owner, recipient));
  if (!receipt.contractAddress) throw new Error("The factory deployment did not create a contract.");
  const address = getAddress(receipt.contractAddress);
  const [feeWallet, fee, surcharge, management, earlyClose] = await Promise.all([
    client.readContract({ address, abi: platformFeeAbi, functionName: "feeRecipient" }),
    client.readContract({ address, abi: platformFeeAbi, functionName: "platformFeeBps" }),
    client.readContract({ address, abi: factoryAbi, functionName: "mintSurchargeBps" }),
    client.readContract({ address, abi: factoryAbi, functionName: "supportsMintManagement" }),
    client.readContract({ address, abi: factoryAbi, functionName: "supportsEarlyMintClose" }),
  ]);
  if (feeWallet.toLowerCase() !== recipient.toLowerCase() || fee !== BigInt(250) || surcharge !== BigInt(200) || !management || !earlyClose) throw new Error("The factory's mint controls or fee terms could not be verified.");
  return address;
}

export async function verifyShowcaseCollection(client: PublicClient, hash: Hash, owner: Address, factory: Address, item: ShowcaseActivationItem, origin: string) {
  const expected = showcaseMintTransaction(owner, factory, item, origin);
  const receipt = await verifiedShowcaseTransaction(client, hash, expected);
  const logs = parseEventLogs({ abi: factoryAbi, eventName: "CollectionCreated", logs: receipt.logs.filter((log) => log.address.toLowerCase() === factory.toLowerCase()), strict: true });
  const matching = logs.filter(({ args }) => args.creator.toLowerCase() === owner.toLowerCase() && args.name === item.title && args.symbol === item.symbol && args.standard === (item.nftKind === "EDITION" ? 2 : 1) && args.soulbound === (item.nftKind === "SOULBOUND"));
  if (matching.length !== 1) throw new Error("The factory receipt does not identify exactly this collection.");
  const address = getAddress(matching[0].args.collection);
  const plan = showcaseCollectionPlan(item, origin);
  const [registered, actualOwner, price, start, supply, limit, uri, royalty, registry, minted, closed, surcharge] = await Promise.all([
    client.readContract({ address: factory, abi: registryAbi, functionName: "collectionCreator", args: [address] }),
    client.readContract({ address, abi: collectionAbi, functionName: "owner" }),
    client.readContract({ address, abi: collectionAbi, functionName: "mintPrice" }),
    client.readContract({ address, abi: collectionAbi, functionName: "mintStartTime" }),
    client.readContract({ address, abi: collectionAbi, functionName: "maxSupply" }),
    client.readContract({ address, abi: collectionAbi, functionName: "maxPerWallet" }),
    client.readContract({ address, abi: collectionAbi, functionName: "metadataURI" }),
    client.readContract({ address, abi: registryAbi, functionName: "royaltyInfo", args: [BigInt(1), BigInt(10_000)] }),
    client.readContract({ address, abi: collectionAbi, functionName: "registry" }),
    client.readContract({ address, abi: collectionAbi, functionName: "totalMinted" }),
    client.readContract({ address, abi: collectionAbi, functionName: "mintClosed" }),
    client.readContract({ address, abi: factoryAbi, functionName: "mintSurchargeBps" }),
  ]);
  if (registered.toLowerCase() !== owner.toLowerCase() || actualOwner.toLowerCase() !== owner.toLowerCase() || price !== plan.price || start !== BigInt(0) || supply !== BigInt(plan.supply) || limit !== BigInt(plan.maxPerWallet) || uri !== plan.uri || royalty[0].toLowerCase() !== owner.toLowerCase() || royalty[1] !== BigInt(item.royaltyBps ?? 0) || registry.toLowerCase() !== factory.toLowerCase() || closed || surcharge !== BigInt(200)) throw new Error("The deployed collection's owner, supply, pricing, metadata or mint controls differ from the plan.");
  return { address, minted: Number(minted), maxPerWallet: plan.maxPerWallet };
}

export function liveShowcaseDescription(item: ShowcaseActivationItem) {
  const credit = item.description?.split("\n\nArtwork:")[1];
  if (!credit) throw new Error("Preserve the original artwork attribution before activating this collection.");
  const format = item.nftKind === "SOULBOUND" ? "Soulbound tokens cannot be transferred or resold. No credential or qualification is promised. " : item.nftKind === "MEMBERSHIP" ? "These collectible membership-format tokens include no events, access or other benefits. " : "";
  return `${item.title} · Artic Showcase\n\nPublic-domain artwork issued as an NFT on Arc Testnet. ${format}Minting uses test USDC with no monetary value. The museum's original artwork is not for sale.\n\nArtwork:${credit}`;
}
