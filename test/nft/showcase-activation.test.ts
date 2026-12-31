import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseUnits, type Address, type Hash, type PublicClient } from "viem";
import { factoryAbi } from "../../lib/protocol";
import { showcaseItems } from "../../prisma/seedCatalog";
import { liveShowcaseDescription, showcaseCollectionPlan, showcaseFactoryTransaction, showcaseFeeTransaction, showcaseMintTransaction, showcaseNftIds, verifiedShowcaseTransaction, verifyShowcaseCollection, verifyShowcaseFactory, type ShowcaseActivationItem } from "../../lib/showcaseActivation";

const origin = "https://articmarketplace.xyz";
const owner = `0x${"1".repeat(40)}` as Address;
const recipient = `0x${"2".repeat(40)}` as Address;
const factory = `0x${"3".repeat(40)}` as Address;
const collection = `0x${"4".repeat(40)}` as Address;
const hash = `0x${"a".repeat(64)}` as Hash;
function item(id = "seed-nft-Telescope Study No. 3"): ShowcaseActivationItem {
  const sample = showcaseItems.find((entry) => entry.id === id)!;
  if (sample.type !== "NFT") throw new Error("Use an NFT fixture.");
  return { id, itemType: "NFT", title: sample.title, nftKind: sample.kind, symbol: sample.symbol, description: "Display sample.\n\nArtwork: Credited public-domain artwork. Source: https://museum.example/art", imageUrl: "/art.jpg", creatorId: "seed-creator-editions", contractAddress: null, imageCount: sample.series?.length || 1, maxSupply: sample.supply, maxPerWallet: 5, mintPriceUsdc: sample.price, royaltyBps: 0, metadataUri: null, mintStartTime: null, mintedCount: 0 };
}
function transactionClient(transaction = showcaseFeeTransaction(owner, recipient, showcaseNftIds[0])) {
  const tx = { hash, from: owner, to: transaction.to ?? null, value: BigInt(transaction.value), input: transaction.data, chainId: 5042002 };
  const receipt = { transactionHash: hash, from: owner, to: transaction.to ?? null, status: "success", contractAddress: transaction.to ? null : factory, logs: [] as unknown[] };
  const rpc = { getChainId: async () => 5042002, getTransaction: async () => tx, getTransactionReceipt: async () => receipt, readContract: async (_request: unknown): Promise<unknown> => { throw new Error("Unexpected contract read"); } };
  return { tx, receipt, rpc, client: rpc as unknown as PublicClient };
}

test("all eight showcase collections preserve prices and supply and use the correct NFT standard", () => {
  assert.equal(showcaseNftIds.length, 8);
  for (const id of showcaseNftIds) {
    const sample = item(id); const original = structuredClone(sample);
    const plan = showcaseCollectionPlan(sample, origin);
    const decoded = decodeFunctionData({ abi: factoryAbi, data: plan.data });
    assert.equal(decoded.functionName, sample.nftKind === "EDITION" ? "createEdition" : "create721");
    assert.equal(decoded.args![3], parseUnits(String(sample.mintPriceUsdc), 18));
    assert.equal(decoded.args![4], BigInt(0));
    assert.equal(decoded.args![5], BigInt(sample.maxSupply!));
    assert.equal(decoded.args![6], BigInt(Math.min(5, sample.maxSupply!)));
    if (decoded.functionName === "create721") assert.equal(decoded.args[8], sample.nftKind === "SOULBOUND");
    assert.deepEqual(sample, original);
    assert.match(plan.uri, sample.imageCount > 1 ? /\/metadata\/$/ : /\/metadata$/);
  }
  assert.equal(showcaseCollectionPlan(item("seed-nft-Ascent"), origin).maxPerWallet, 2);
  assert.match(showcaseCollectionPlan(item(), origin).uri, /Telescope%20Study%20No\.%203/);
});

test("activation rejects unrelated artwork, existing contracts and custom immutable settings", () => {
  assert.throws(() => showcaseCollectionPlan({ ...item(), id: "creator-original" }, origin), /eight added/);
  assert.throws(() => showcaseCollectionPlan({ ...item(), itemType: "WEB2_ART" }, origin), /eight added/);
  assert.throws(() => showcaseMintTransaction(owner, factory, { ...item(), contractAddress: collection }, origin), /never be deployed again/);
  assert.throws(() => showcaseCollectionPlan({ ...item(), metadataUri: "https://custom.example/metadata" }, origin), /custom schedule or metadata/);
  assert.throws(() => showcaseCollectionPlan(item(), "http://unsafe.example"), /HTTPS/);
});

test("creation payments use exactly 2 native test USDC and bind each receipt to one collection", () => {
  const a = showcaseFeeTransaction(owner, recipient, showcaseNftIds[0]);
  const b = showcaseFeeTransaction(owner, recipient, showcaseNftIds[1]);
  assert.equal(BigInt(a.value), parseUnits("2", 18)); assert.notEqual(a.data, b.data);
  assert.equal(a.to, recipient); assert.equal(BigInt(a.chainId), BigInt(5042002));
});

test("transaction verification rejects wrong signers, recipients, amounts, payloads, chains and failed receipts", async () => {
  const expected = showcaseFeeTransaction(owner, recipient, showcaseNftIds[0]);
  const valid = transactionClient(expected); await verifiedShowcaseTransaction(valid.client, hash, expected);
  for (const change of [{ from: recipient }, { to: owner }, { value: BigInt(2) }, { input: "0x" }, { chainId: 1 }]) {
    const view = transactionClient(expected); Object.assign(view.tx, change);
    await assert.rejects(verifiedShowcaseTransaction(view.client, hash, expected), /does not match/);
  }
  const reverted = transactionClient(expected); reverted.receipt.status = "reverted";
  await assert.rejects(verifiedShowcaseTransaction(reverted.client, hash, expected), /reverted/);
  const wrongRpc = transactionClient(expected); wrongRpc.rpc.getChainId = async () => 1;
  await assert.rejects(verifiedShowcaseTransaction(wrongRpc.client, hash, expected), /Arc Testnet/);
});

test("factory deployment verifies exact constructor terms and the early-close capability", async () => {
  const view = transactionClient(showcaseFactoryTransaction(owner, recipient));
  let earlyClose = true;
  view.rpc.readContract = async (request) => { const { functionName } = request as { functionName: string }; return functionName === "feeRecipient" ? recipient : functionName === "platformFeeBps" ? BigInt(250) : functionName === "mintSurchargeBps" ? BigInt(200) : functionName === "supportsEarlyMintClose" ? earlyClose : true; };
  assert.equal(await verifyShowcaseFactory(view.client, hash, owner, recipient), factory);
  earlyClose = false; await assert.rejects(verifyShowcaseFactory(view.client, hash, owner, recipient), /mint controls or fee terms/);
});

test("collection attachment requires the exact event, metadata, mint settings and owner", async () => {
  const sample = item(); const plan = showcaseCollectionPlan(sample, origin);
  const view = transactionClient(showcaseMintTransaction(owner, factory, sample, origin));
  view.receipt.logs = [{ address: factory, topics: encodeEventTopics({ abi: factoryAbi, eventName: "CollectionCreated", args: { creator: owner, collection } }), data: encodeAbiParameters([{ type: "uint8" }, { type: "bool" }, { type: "string" }, { type: "string" }], [1, false, sample.title, sample.symbol!]) }];
  const values: Record<string, unknown> = { collectionCreator: owner, owner, mintPrice: plan.price, mintStartTime: BigInt(0), maxSupply: BigInt(plan.supply), maxPerWallet: BigInt(plan.maxPerWallet), metadataURI: plan.uri, royaltyInfo: [owner, BigInt(0)], registry: factory, totalMinted: BigInt(0), mintClosed: false, mintSurchargeBps: BigInt(200) };
  view.rpc.readContract = async (request) => values[(request as { functionName: string }).functionName];
  assert.deepEqual(await verifyShowcaseCollection(view.client, hash, owner, factory, sample, origin), { address: collection, minted: 0, maxPerWallet: 3 });
  values.metadataURI = "https://wrong.example/";
  await assert.rejects(verifyShowcaseCollection(view.client, hash, owner, factory, sample, origin), /differ from the plan/);
  values.metadataURI = plan.uri; view.receipt.logs = [];
  await assert.rejects(verifyShowcaseCollection(view.client, hash, owner, factory, sample, origin), /exactly this collection/);
});

test("live descriptions retain artwork attribution and explain soulbound and membership limits", () => {
  for (const id of showcaseNftIds) { const sample = item(id); const description = liveShowcaseDescription(sample); assert.match(description, /Arc Testnet/); assert.match(description, /Artwork: Credited public-domain artwork\. Source:/); assert.doesNotMatch(description, /Display sample/); if (sample.nftKind === "SOULBOUND") assert.match(description, /cannot be transferred/); if (sample.nftKind === "MEMBERSHIP") assert.match(description, /include no events/); }
  assert.throws(() => liveShowcaseDescription({ ...item(), description: "No credits" }), /attribution/);
});
