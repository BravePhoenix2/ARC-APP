import { InputValidationError } from "@/lib/inputValidation";
import { isAddress, parseAbi, parseUnits, formatUnits, zeroAddress, type Address } from "viem";
import { arcChain } from "@/lib/arcConfig";

function configuredAddress(value: string | undefined): Address | null {
  return value && isAddress(value) && value !== zeroAddress ? value as Address : null;
}

export const protocol = {
  factory: configuredAddress(process.env.NEXT_PUBLIC_STUDIO_FACTORY_ADDRESS),
  auctions: configuredAddress(process.env.NEXT_PUBLIC_AUCTION_HOUSE_ADDRESS),
  legacyAuctions: Array.from(new Set((process.env.NEXT_PUBLIC_LEGACY_AUCTION_HOUSE_ADDRESSES || "").split(",").map((value) => configuredAddress(value.trim())?.toLowerCase()).filter((value): value is Address => !!value))),
  artMarket: configuredAddress(process.env.NEXT_PUBLIC_ART_MARKET_ADDRESS),
  isTestnet: arcChain.id === 5042002,
};

/** One collection creation costs 2 native test USDC; gas is separate. */
export const COLLECTION_CREATION_FEE = parseUnits("2", 18);
/** Preserve payments made before the fee reduction. */
export const LEGACY_COLLECTION_CREATION_FEE = parseUnits("5", 18);
export const validCreationCredit = (amount: string) => amount === COLLECTION_CREATION_FEE.toString() || amount === LEGACY_COLLECTION_CREATION_FEE.toString();

export function artMarketForItem(item: { artMarketAddress?: string | null }): Address | null {
  return item.artMarketAddress ? configuredAddress(item.artMarketAddress) : protocol.artMarket;
}

/** Read the deployed terms: environment defaults are only for new deployments. */
export const platformFeeAbi = parseAbi([
  "function feeRecipient() view returns (address)",
  "function platformFeeBps() view returns (uint256)",
  "function pendingPlatformFees() view returns (uint256)",
  "function totalPlatformFees() view returns (uint256)",
  "function withdrawPlatformFees(address receiver)",
]);

export function splitPlatformFee(gross: bigint, bps: bigint | number) {
  if (typeof bps === "number" && !Number.isInteger(bps)) throw new InputValidationError("Fee must use whole basis points.");
  const rate = BigInt(bps);
  if (gross < BigInt(0) || rate < BigInt(0) || rate > BigInt(1000)) throw new InputValidationError("Invalid sale amount or platform fee.");
  const platformFee = gross * rate / BigInt(10_000);
  return { gross, platformFee, net: gross - platformFee };
}

/** Add a buyer-paid platform fee to a creator's base mint price. */
export function addPlatformFee(base: bigint, bps: bigint | number) {
  const { platformFee } = splitPlatformFee(base, bps);
  return { base, platformFee, total: base + platformFee };
}

export function formatFeePercent(bps: bigint | number): string {
  splitPlatformFee(BigInt(0), bps);
  return `${Number(bps) / 100}%`;
}

export const factoryAbi = parseAbi([
  "function nftMarket() view returns (address)",
  "function supportsEarlyMintClose() pure returns (bool)",
  "function supportsMintManagement() pure returns (bool)",
  "function supportsMintPhases() pure returns (bool)",
  "function supportsImageSeries() pure returns (bool)",
  "function supportsMintSurcharge() pure returns (bool)",
  "function mintSurchargeBps() view returns (uint256)",
  "function create721(string name_,string symbol_,string metadataURI_,uint256 mintPrice_,uint256 mintStartTime_,uint256 maxSupply_,uint256 maxPerWallet_,uint96 royaltyBps_,bool soulbound_) returns (address)",
  "function create721WithPhases(string name_,string symbol_,string metadataURI_,uint256 mintPrice_,uint256 mintStartTime_,uint256 maxSupply_,uint256 maxPerWallet_,uint96 royaltyBps_,bool soulbound_,(bytes32 root,bytes32 collectionKey,uint64 ultimateStart,uint64 fcfsStart,uint64 publicStart,uint32 ultimateLimit,uint32 fcfsLimit,uint32 publicLimit,uint256 ultimatePrice,uint256 fcfsPrice) config) returns (address)",
  "function create721WithManagedPhases(string name_,string symbol_,string metadataURI_,uint256 mintPrice_,uint256 mintStartTime_,uint256 maxSupply_,uint256 maxPerWallet_,uint96 royaltyBps_,bool soulbound_,(bytes32 root,bytes32 collectionKey,uint64 ultimateStart,uint64 fcfsStart,uint64 publicStart,uint32 ultimateLimit,uint32 fcfsLimit,uint32 publicLimit,uint256 ultimatePrice,uint256 fcfsPrice) config,uint256 guaranteedAllocation) returns (address)",
  "function createEdition(string name_,string symbol_,string metadataURI_,uint256 mintPrice_,uint256 mintStartTime_,uint256 maxSupply_,uint256 maxPerWallet_,uint96 royaltyBps_) returns (address)",
  "function createEditionWithPhases(string name_,string symbol_,string metadataURI_,uint256 mintPrice_,uint256 mintStartTime_,uint256 maxSupply_,uint256 maxPerWallet_,uint96 royaltyBps_,(bytes32 root,bytes32 collectionKey,uint64 ultimateStart,uint64 fcfsStart,uint64 publicStart,uint32 ultimateLimit,uint32 fcfsLimit,uint32 publicLimit,uint256 ultimatePrice,uint256 fcfsPrice) config) returns (address)",
  "function createEditionWithManagedPhases(string name_,string symbol_,string metadataURI_,uint256 mintPrice_,uint256 mintStartTime_,uint256 maxSupply_,uint256 maxPerWallet_,uint96 royaltyBps_,(bytes32 root,bytes32 collectionKey,uint64 ultimateStart,uint64 fcfsStart,uint64 publicStart,uint32 ultimateLimit,uint32 fcfsLimit,uint32 publicLimit,uint256 ultimatePrice,uint256 fcfsPrice) config,uint256 guaranteedAllocation) returns (address)",
  "function hasMinted(address) view returns (bool)",
  "function collectionCreator(address) view returns (address)",
  "event CollectionCreated(address indexed creator,address indexed collection,uint8 standard,bool soulbound,string name,string symbol)",
]);

export const collectionAbi = parseAbi([
  "error IncorrectPayment()",
  "error ExceedsWalletLimit()",
  "error ExceedsMaxSupply()",
  "error InvalidQuantity()",
  "error MintingNotStarted()",
  "error InvalidSupplyReduction()",
  "error MintingIsClosed()",
  "error PhaseNotOpen()",
  "error NotAllowlisted()",
  "error PhaseLimitExceeded()",
  "error OwnableUnauthorizedAccount(address account)",
  "function supportsEarlyMintClose() pure returns (bool)",
  "function supportsMintManagement() pure returns (bool)",
  "function mintClosed() view returns (bool)",
  "function guaranteedAllocation() view returns (uint256)",
  "function guaranteedMinted() view returns (uint256)",
  "function updateAllowlistRoot(bytes32 root,uint256 guaranteedAllocation)",
  "function reduceMaxSupply(uint256 newMaxSupply)",
  "function closeMinting()",
  "function mint(uint256 quantity) payable",
  "function mintAllowlisted(uint256 quantity,uint8 tier,bytes32[] proof) payable",
  "function supportsMintSurcharge() pure returns (bool)",
  "function mintSurchargeBps() view returns (uint256)",
  "function phasesEnabled() view returns (bool)",
  "function currentMintPhase() view returns (uint8)",
  "function phaseMinted(uint8,address) view returns (uint256)",
  "function registry() view returns (address)",
  "function mintPhases() view returns (bytes32 root,bytes32 collectionKey,uint64 ultimateStart,uint64 fcfsStart,uint64 publicStart,uint32 ultimateLimit,uint32 fcfsLimit,uint32 publicLimit,uint256 ultimatePrice,uint256 fcfsPrice)",
  "function mintPrice() view returns (uint256)",
  "function mintStartTime() view returns (uint256)",
  "function maxSupply() view returns (uint256)",
  "function maxPerWallet() view returns (uint256)",
  "function totalMinted() view returns (uint256)",
  "function mintedByWallet(address) view returns (uint256)",
  "function metadataURI() view returns (string)",
  "function owner() view returns (address)",
  "function withdraw(address receiver)",
  "function soulbound() view returns (bool)",
  "function ownerOf(uint256) view returns (address)",
  "function locked(uint256) view returns (bool)",
  "function approve(address to,uint256 tokenId)",
]);

export const auctionAbi = parseAbi([
  "function supportsAssetAuctions() pure returns (bool)",
  "function createAssetAuction(bytes32 assetKey,uint8 assetKind,uint256 reservePrice,uint64 endsAt) returns (uint256 auctionId)",
  "function auctionAssets(uint256) view returns (bytes32 assetKey,uint8 assetKind)",
  "function assetAuctionIds(address seller,bytes32 assetKey) view returns (uint256)",
  "event AssetAuctionCreated(uint256 indexed auctionId,address indexed seller,bytes32 indexed assetKey,uint8 assetKind,uint256 reservePrice,uint64 endsAt)",
  "function nextAuctionId() view returns (uint256)",
  "function auctions(uint256) view returns (address seller,address nft,uint256 tokenId,uint256 reservePrice,address highestBidder,uint256 highestBid,uint64 endsAt,bool settled,bool nftClaimed)",
  "function createAuction(address nft,uint256 tokenId,uint256 reservePrice,uint64 endsAt) returns (uint256)",
  "function bid(uint256 auctionId) payable",
  "function settle(uint256 auctionId)",
  "function cancelAuction(uint256 auctionId)",
  "function claimNFT(uint256 auctionId,address receiver)",
  "function withdraw(address receiver)",
  "function pendingReturns(address) view returns (uint256)",
  "function nextRewardRoundId() view returns (uint256)",
  "function rewardRounds(uint256) view returns (address sponsor,uint64 closesAt,uint32 maxParticipants,uint32 participantCount,uint256 pool,uint256 sharePerParticipant,bool settled)",
  "function hasJoinedReward(uint256,address) view returns (bool)",
  "function rewardClaimed(uint256,address) view returns (bool)",
  "function isRewardEligible(address) view returns (bool)",
  "function createRewardRound(uint64 closesAt,uint32 maxParticipants) payable returns (uint256)",
  "function joinRewardRound(uint256)",
  "function settleRewardRound(uint256)",
  "function claimReward(uint256,address receiver)",
]);

export const artMarketAbi = parseAbi([
  "function nextListingId() view returns (uint256)",
  "function listings(uint256) view returns (address seller,bytes32 artId,uint256 price,address buyer,bool cancelled)",
  "function createListing(bytes32 artId,uint256 price) returns (uint256)",
  "function buyListing(uint256) payable",
  "function cancelListing(uint256)",
  "function hasPurchasedArt(address) view returns (bool)",
  "function pendingReturns(address) view returns (uint256)",
  "function withdraw(address receiver)",
  "event ArtListed(uint256 indexed listingId,address indexed seller,bytes32 indexed artId,uint256 price)",
  "event ArtPurchased(uint256 indexed listingId,address indexed buyer,uint256 price)",
]);

// Native USDC uses 18 decimals. The optional ERC-20 interface's 6 decimals
// must never be used for these payable contract calls.
export function usdcAmount(value: string, allowZero = false): bigint {
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(value) || Number(value) > 1_000_000 || (!allowZero && Number(value) === 0)) {
    throw new InputValidationError(`Enter ${allowZero ? "0 to" : "a positive amount up to"} 1,000,000 USDC, with at most six decimal places.`);
  }
  return parseUnits(value, 18);
}

export function displayUsdc(value: bigint): string {
  if (value > BigInt(0) && value < BigInt("1000000000000")) return formatUnits(value, 18);
  return Number(formatUnits(value, 18)).toLocaleString(undefined, { maximumFractionDigits: 6 });
}

/** Round a protocol minimum up to the six-decimal precision of bid inputs. */
export function minimumUsdcBid(highest: bigint, reserve: bigint): bigint {
  const step = BigInt("1000000000000");
  const minimum = highest === BigInt(0) ? reserve : highest + (highest / BigInt(20) || BigInt(1));
  return ((minimum + step - BigInt(1)) / step) * step;
}

export function transactionError(cause: unknown): string {
  const seen = new Set<unknown>();
  let error = cause;
  const messages: string[] = [];
  const reverts: Record<string, string> = {
    IncorrectPayment: "The mint price changed or could not be verified. Refresh the collection price and try again.",
    ExceedsWalletLimit: "This quantity exceeds your wallet’s mint limit.",
    ExceedsMaxSupply: "There are not enough tokens left to mint this quantity.",
    InvalidQuantity: "Enter a valid whole number of tokens to mint.",
    InvalidSupplyReduction: "The new supply must be lower than the current supply and cover all minted and reserved tokens.",
    MintingIsClosed: "The creator has closed minting for this collection.",
    MintingNotStarted: "Minting has not opened yet.",
    PhaseNotOpen: "This mint phase is not open. Refresh the collection and try again.",
    NotAllowlisted: "This wallet does not have access to the current mint phase.",
    PhaseLimitExceeded: "This quantity exceeds your allocation for the current mint phase.",
    OwnableUnauthorizedAccount: "Select the creator wallet that owns this collection.",
  };
  while (error && typeof error === "object" && !seen.has(error)) {
    seen.add(error);
    const detail = error as { code?: number | string; name?: string; message?: string; shortMessage?: string; details?: string; data?: { errorName?: string }; cause?: unknown };
    if (detail.code === 4001 || detail.code === "user_rejected_request" || detail.name === "UserRejectedRequestError") return "Transaction cancelled. You can try again when you are ready.";
    if (detail.data?.errorName && reverts[detail.data.errorName]) return reverts[detail.data.errorName];
    for (const message of [detail.shortMessage, detail.details, detail.message]) if (typeof message === "string") messages.push(message);
    error = detail.cause;
  }
  const all = messages.join(" ");
  if (/request exceeds defined limit|rate.?limit|too many requests|\b429\b|request limit reached/i.test(all)) return "Arc’s RPC is busy. Wait a moment, then try again.";
  if (/insufficient funds|insufficient balance|exceeds the balance/i.test(all)) return "Your wallet needs more test USDC for this transaction and network gas.";
  if (/timed? ?out|timeout|failed to fetch|network error|http request failed/i.test(all)) return "Arc could not be reached. Check your connection and try again.";
  for (const [name, message] of Object.entries(reverts)) if (all.includes(name)) return message;
  const message = messages.find((value) => !/unknown rpc|internal json.rpc|internal error/i.test(value));
  return message?.split("\n")[0].slice(0, 240) || "The wallet could not complete the request. Check its transaction activity before trying again.";
}
