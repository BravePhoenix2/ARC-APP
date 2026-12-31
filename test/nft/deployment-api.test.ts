import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, parseAbi, parseUnits, toHex, type Address, type Hash } from "viem";

const directory = mkdtempSync(join(tmpdir(), "artiq-deployment-"));
const origin = "http://localhost:3000";
const canonicalOrigin = "https://artiq.example";
const factory = "0x1111111111111111111111111111111111111111" as Address;
const market = "0x2222222222222222222222222222222222222222" as Address;
const owner = "0x3333333333333333333333333333333333333333" as Address;
const other = "0x4444444444444444444444444444444444444444" as Address;
const contract = "0x5555555555555555555555555555555555555555" as Address;
const anotherContract = "0x6666666666666666666666666666666666666666" as Address;
process.env.DATABASE_URL = `file:${join(directory, "test.db")}`;
process.env.ARTIQ_APP_ORIGIN = canonicalOrigin;
process.env.NEXT_PUBLIC_ARC_CHAIN_ID = "5042002";
process.env.NEXT_PUBLIC_STUDIO_FACTORY_ADDRESS = factory;
process.env.NEXT_PUBLIC_ART_MARKET_ADDRESS = market;
process.env.FEE_RECIPIENT_ADDRESS = market;

let db: typeof import("../../lib/prisma")["prisma"];
let deployment: typeof import("../../app/api/items/[id]/deployment/route");
let artListing: typeof import("../../app/api/items/[id]/art-listing/route");
let detail: typeof import("../../app/api/items/[id]/route");
let metadata: typeof import("../../app/api/items/[id]/metadata/route");
let mintTime: typeof import("../../app/api/items/[id]/mint-time/route");
let orderRoute: typeof import("../../app/api/items/[id]/order/route");
let rpcChainId = 5042002;
let ownerUserId: string;
let ownerCookie: string;
let otherCookie: string;
let emailCookie: string;
let emailUserId: string;
let reads = 0;
let restore: () => void;
const receipts = new Map<string, Record<string, unknown>>();
const transactions = new Map<string, Record<string, unknown>>();
const settings = new Map<string, Record<string, unknown>>();
const factoryEvent = parseAbi(["event CollectionCreated(address indexed creator,address indexed collection,uint8 standard,bool soulbound,string name,string symbol)"]);
const listingEvent = parseAbi(["event ArtListed(uint256 indexed listingId,address indexed seller,bytes32 indexed artId,uint256 price)"]);
let testTime = Date.now();

function hash(): Hash { return `0x${randomBytes(32).toString("hex")}`; }
async function cookie(walletAddress: string) {
  const token = randomBytes(32).toString("hex");
  await db.walletSession.create({ data: { walletAddress, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86_400_000) } });
  return `artiq_wallet_session=${token}`;
}
function request(path: string, body?: unknown, authentication = "owner", browserOrigin = origin, method = body === undefined ? "GET" : "POST") {
  const login: Record<string, string> = authentication === "owner" ? { Cookie: ownerCookie, "X-Wallet-Address": owner } : authentication === "other" ? { Cookie: otherCookie, "X-Wallet-Address": other } : authentication === "email" ? { Cookie: emailCookie, "X-Artiq-Account-ID": emailUserId } : {};
  return new NextRequest(`${origin}${path}`, { method, headers: { Origin: browserOrigin, ...login, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function nft(overrides: Record<string, unknown> = {}, paid = true) {
  const item = await db.item.create({ data: { creatorId: ownerUserId, itemType: "NFT", title: "Night study", description: "A published collection.", imageUrl: "/api/uploads/abcdefghijklmnopqrstuvwx", nftKind: "COLLECTIBLE", symbol: "NIGHT", maxSupply: 50, maxPerWallet: 2, mintPriceUsdc: 2.5, royaltyBps: 500, status: "UPCOMING", attributes: [{ trait_type: "Palette", value: "Blue" }], ...overrides } });
  if (paid) await db.collectionCreationPayment.create({ data: {
    itemId: item.id, ownerUserId: item.creatorId, txHash: hash(), payerWallet: owner,
    recipientWallet: market, chainId: 5042002, amount: parseUnits("5", 18).toString(),
  } });
  return item;
}
function collectionReceipt(item: Awaited<ReturnType<typeof nft>>, address = contract, creator = owner, changes: Record<string, unknown> = {}): Hash {
  const factorySettings = settings.get(factory.toLowerCase()) || {};
  factorySettings.supportsMintSurcharge ??= true;
  factorySettings.mintSurchargeBps ??= BigInt(200);
  settings.set(factory.toLowerCase(), factorySettings);
  const txHash = hash();
  receipts.set(txHash, {
    status: "success", to: factory, from: creator,
    logs: [{ address: factory, topics: encodeEventTopics({ abi: factoryEvent, eventName: "CollectionCreated", args: { creator, collection: address } }), data: encodeAbiParameters([{ type: "uint8" }, { type: "bool" }, { type: "string" }, { type: "string" }], [item.nftKind === "EDITION" ? 2 : 1, item.nftKind === "SOULBOUND", item.title, item.symbol || "ARTIQ"]) }],
    ...changes,
  });
  settings.set(address.toLowerCase(), {
    supportsMintSurcharge: true,
    mintSurchargeBps: BigInt(200),
    collectionCreator: creator, owner: creator, mintPrice: parseUnits(String(item.mintPriceUsdc ?? 0), 18),
    mintStartTime: BigInt(item.mintStartTime ? Math.floor(item.mintStartTime.getTime() / 1000) : 0),
    maxSupply: BigInt(item.maxSupply ?? 0), maxPerWallet: BigInt(item.maxPerWallet ?? item.maxSupply ?? 0),
    metadataURI: item.metadataUri || `${canonicalOrigin}/api/items/${item.id}/metadata`,
    royaltyInfo: [creator, BigInt(item.royaltyBps ?? 0)],
  });
  return txHash;
}
function listingReceipt(itemId: string, price = parseUnits("25", 18), seller = owner, listingId = BigInt(1)): Hash {
  const txHash = hash();
  receipts.set(txHash, { status: "success", to: market, from: seller, logs: [{ address: market, topics: encodeEventTopics({ abi: listingEvent, eventName: "ArtListed", args: { listingId, seller, artId: keccak256(toHex(itemId)) } }), data: encodeAbiParameters([{ type: "uint256" }], [price]) }] });
  return txHash;
}

before(async () => {
  writeFileSync(join(directory, "test.db"), "");
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "db", "push"], { env: process.env, stdio: "pipe" });
  ({ prisma: db } = await import("../../lib/prisma"));
  ownerUserId = (await db.user.create({ data: { walletAddress: owner, email: "private@example.com", emailVerifiedAt: new Date(), username: "Nia" } })).id;
  await db.user.create({ data: { walletAddress: other } });
  ownerCookie = await cookie(owner); otherCookie = await cookie(other);
  emailUserId = (await db.user.create({ data: { email: "email.creator@example.com", emailVerifiedAt: new Date() } })).id;
  const token = randomBytes(32).toString("hex");
  await db.emailSession.create({ data: { userId: emailUserId, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86_400_000) } });
  emailCookie = `artiq_email_session=${token}`;
  const { deploymentClient } = await import("../../lib/deploymentVerification");
  const originalReceipt = deploymentClient.getTransactionReceipt;
  const originalTransaction = deploymentClient.getTransaction;
  const originalRead = deploymentClient.readContract;
  const originalChain = deploymentClient.getChainId;
  const originalBlock = deploymentClient.getBlock;
  Object.assign(deploymentClient, {
    getChainId: async () => rpcChainId,
    getBlock: async () => ({ number: BigInt(1_000), timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
    getTransactionReceipt: async ({ hash: txHash }: { hash: Hash }) => { reads++; const result = receipts.get(txHash); if (!result) throw new Error("Receipt not found"); return result; },
    getTransaction: async ({ hash: txHash }: { hash: Hash }) => { reads++; const result = transactions.get(txHash); if (!result) throw new Error("Transaction not found"); return result; },
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: unknown[] }) => {
      reads++;
      const key = functionName === "collectionCreator" ? String(args?.[0]).toLowerCase() : address.toLowerCase();
      const result = settings.get(key)?.[functionName];
      if (result === undefined) throw new Error("Unexpected contract read");
      return result;
    },
  });
  restore = () => Object.assign(deploymentClient, { getTransactionReceipt: originalReceipt, getTransaction: originalTransaction, readContract: originalRead, getChainId: originalChain, getBlock: originalBlock });
  [deployment, artListing, detail, metadata, mintTime] = await Promise.all([
    import("../../app/api/items/[id]/deployment/route"), import("../../app/api/items/[id]/art-listing/route"),
    import("../../app/api/items/[id]/route"), import("../../app/api/items/[id]/metadata/route"),
    import("../../app/api/items/[id]/mint-time/route"),
  ]);
  orderRoute = await import("../../app/api/items/[id]/order/route");
});
after(async () => { restore?.(); await db?.$disconnect(); rmSync(directory, { recursive: true, force: true }); });
beforeEach((t) => {
  // Each scenario has its own quota window; shared fixture sessions last a day.
  testTime += 60_000;
  assert.ok("mock" in t, "This hook runs for individual tests.");
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
});
afterEach(async () => {
  // Contract fixtures are reused between tests; attached catalog entries must
  // not leak into another test's uniqueness checks.
  await db.item.updateMany({ where: { itemType: "NFT" }, data: { contractAddress: null, deploymentFactory: null } });
});

test("public detail and token metadata omit private identity and use the configured canonical origin", async () => {
  const item = await nft();
  const anonymous = await detail.GET(request(`/api/items/${item.id}`, undefined, "anonymous"), { params: Promise.resolve({ id: item.id }) });
  assert.equal(anonymous.headers.get("cache-control"), "private, no-store");
  const publicBody = await anonymous.json();
  assert.equal(publicBody.isOwner, false);
  assert.deepEqual(publicBody.item.creator, { id: ownerUserId, walletAddress: owner, username: "Nia" });
  const ownerBody = await (await detail.GET(request(`/api/items/${item.id}`), { params: Promise.resolve({ id: item.id }) })).json();
  assert.equal(ownerBody.isOwner, true);
  const metadataRequest = request(`/api/items/${item.id}/metadata`, undefined, "anonymous");
  metadataRequest.headers.set("host", "attacker.example");
  metadataRequest.headers.set("x-forwarded-host", "attacker.example");
  const token = await metadata.GET(metadataRequest, { params: Promise.resolve({ id: item.id }) });
  assert.deepEqual(await token.json(), { name: item.title, description: item.description, image: `${canonicalOrigin}${item.imageUrl}`, attributes: [{ trait_type: "Palette", value: "Blue" }] });
});

test("collections without a saved symbol recover both current and pre-rename deployment receipts", async () => {
  for (const [index, symbol] of ["ARTIC", "ARTIQ"].entries()) {
    const item = await nft({ symbol: null });
    const address = `0x${String(index + 6).repeat(40)}` as Address;
    const txHash = collectionReceipt({ ...item, symbol }, address);
    const response = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 200, await response.text());
    assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).contractAddress?.toLowerCase(), address);
  }
});

test("deployment rejects wrong origins, anonymous requests, other accounts, and unbound sessions before RPC", async () => {
  const item = await nft();
  const before = reads;
  const payload = { txHash: hash() };
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, payload, "owner", "https://attacker.example"), { params: Promise.resolve({ id: item.id }) })).status, 403);
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, payload, "anonymous"), { params: Promise.resolve({ id: item.id }) })).status, 401);
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, payload, "other"), { params: Promise.resolve({ id: item.id }) })).status, 403);
  const unbound = request(`/api/items/${item.id}/deployment`, payload);
  unbound.headers.set("X-Wallet-Address", other);
  assert.equal((await deployment.POST(unbound, { params: Promise.resolve({ id: item.id }) })).status, 401);
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: "invalid" }), { params: Promise.resolve({ id: item.id }) })).status, 400);
  assert.equal(reads, before);
});

test("deployment checks successful factory receipts, metadata, mint settings, creator, and royalties", async () => {
  const item = await nft();
  rpcChainId = 1;
  try {
    const response = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: collectionReceipt(item) }), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Arc Testnet/);
  } finally { rpcChainId = 5042002; }
  for (const changes of [{ status: "reverted" }, { to: market }, { logs: [] }]) {
    const txHash = collectionReceipt(item, contract, owner, changes);
    assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 400);
  }
  for (const txHash of [
    collectionReceipt({ ...item, title: "A different collection" }),
    collectionReceipt({ ...item, symbol: "WRONG" }),
    collectionReceipt({ ...item, nftKind: "EDITION" }),
    collectionReceipt({ ...item, nftKind: "SOULBOUND" }),
  ]) assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 400, "the factory event must identify the approved NFT kind, name, and symbol");
  const spoofedFactoryHash = collectionReceipt(item);
  (receipts.get(spoofedFactoryHash)!.logs as Array<{ address: Address }>)[0].address = other;
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: spoofedFactoryHash }), { params: Promise.resolve({ id: item.id }) })).status, 400);
  for (const [field, value] of [["metadataURI", "https://attacker.example/metadata.json"], ["mintPrice", BigInt(1)], ["maxSupply", BigInt(51)], ["maxPerWallet", BigInt(3)], ["mintStartTime", BigInt(123)], ["owner", other], ["royaltyInfo", [owner, BigInt(900)]], ["supportsMintSurcharge", false]] as const) {
    const txHash = collectionReceipt(item);
    settings.get(contract.toLowerCase())![field] = value;
    assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 400, field);
  }
  const oldFactoryHash = collectionReceipt(item);
  settings.get(factory.toLowerCase())!.supportsMintSurcharge = false;
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: oldFactoryHash }), { params: Promise.resolve({ id: item.id }) })).status, 400, "the configured factory must support buyer-paid mint fees");
  settings.get(factory.toLowerCase())!.supportsMintSurcharge = true;
  const foreignWalletTx = collectionReceipt(item, contract, other);
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: foreignWalletTx }), { params: Promise.resolve({ id: item.id }) })).status, 403);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).contractAddress, null);
});

test("verified deployment is idempotent, protects existing contracts, and resolves concurrent linking once", async () => {
  const item = await nft();
  const firstHash = collectionReceipt(item, contract);
  const secondHash = collectionReceipt(item, anotherContract);
  const responses = await Promise.all([firstHash, secondHash].map((txHash) => deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(current.status, "LIVE");
  const winningHash = current.contractAddress?.toLowerCase() === contract.toLowerCase() ? firstHash : secondHash;
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: winningHash }), { params: Promise.resolve({ id: item.id }) })).status, 200);
  const existing = await nft({ contractAddress: market });
  const replacementHash = collectionReceipt(existing);
  assert.equal((await deployment.POST(request(`/api/items/${existing.id}/deployment`, { txHash: replacementHash }), { params: Promise.resolve({ id: existing.id }) })).status, 409);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: existing.id } })).contractAddress, market);
});

test("unpaid collections cannot attach a deployment and payment credit must match the creator and fee", async () => {
  const item = await nft({}, false);
  const txHash = collectionReceipt(item);
  const path = `/api/items/${item.id}/deployment`;
  const context = { params: Promise.resolve({ id: item.id }) };
  const before = reads;
  let response = await deployment.POST(request(path, { txHash }), context);
  assert.equal(response.status, 402);
  assert.equal((await response.json()).code, "COLLECTION_CREATION_FEE_REQUIRED");
  assert.equal(reads, before, "an unpaid deployment is rejected before an RPC request");
  const payment = { itemId: item.id, ownerUserId, txHash: hash(), payerWallet: other, recipientWallet: market, chainId: 5042002, amount: parseUnits("5", 18).toString() };
  await db.collectionCreationPayment.create({ data: payment });
  for (const change of [{ amount: "4" }, { chainId: 1 }, { ownerUserId: emailUserId }]) {
    await db.collectionCreationPayment.update({ where: { itemId: item.id }, data: { ...payment, ...change } });
    response = await deployment.POST(request(path, { txHash }), context);
    assert.equal(response.status, 402);
    assert.equal(reads, before);
  }
  await db.collectionCreationPayment.update({ where: { itemId: item.id }, data: payment });
  response = await deployment.POST(request(path, { txHash }), context);
  assert.equal(response.status, 200, "confirmed credit belongs to the collection, so switching linked wallets never charges twice");
});

test("failed collection creation retains its verified payment for a later retry", async () => {
  const item = await nft();
  const path = `/api/items/${item.id}/deployment`;
  const context = { params: Promise.resolve({ id: item.id }) };
  const payment = await db.collectionCreationPayment.findUniqueOrThrow({ where: { itemId: item.id } });
  const reverted = collectionReceipt(item, contract, owner, { status: "reverted" });
  assert.equal((await deployment.POST(request(path, { txHash: reverted }), context)).status, 400);
  assert.equal((await db.collectionCreationPayment.findUniqueOrThrow({ where: { itemId: item.id } })).txHash, payment.txHash);
  const valid = collectionReceipt(item);
  assert.equal((await deployment.POST(request(path, { txHash: valid }), context)).status, 200);
  assert.equal((await deployment.POST(request(path, { txHash: valid }), context)).status, 200);
  assert.equal(await db.collectionCreationPayment.count({ where: { itemId: item.id } }), 1);
});

test("previously linked collections retain their original factory and do not owe a new creation fee", async () => {
  const item = await nft({ contractAddress: contract, deploymentFactory: factory }, false);
  const txHash = collectionReceipt(item);
  const { protocol } = await import("../../lib/protocol");
  const configured = protocol.factory;
  try {
    protocol.factory = anotherContract;
    const response = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal(await db.collectionCreationPayment.count({ where: { itemId: item.id } }), 0);
  } finally { protocol.factory = configured; }
});

test("the existing legacy factory creates paid collections without requiring a mint-surcharge upgrade", async () => {
  const item = await nft();
  const txHash = collectionReceipt(item);
  const factorySettings = settings.get(factory.toLowerCase())!;
  try {
    factorySettings.supportsMintSurcharge = false;
    settings.get(contract.toLowerCase())!.supportsMintSurcharge = false;
    const response = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).deploymentFactory, factory);
  } finally { factorySettings.supportsMintSurcharge = true; }
});

test("email sessions cannot attach another wallet's receipt without verified wallet ownership", async () => {
  const item = await nft({ creatorId: emailUserId, nftKind: "SOULBOUND", royaltyBps: 0, mintPriceUsdc: 0, maxPerWallet: 1 });
  const txHash = collectionReceipt(item, contract, other);
  const response = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }, "email"), { params: Promise.resolve({ id: item.id }) });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /verified wallet/);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).contractAddress, null);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: emailUserId } })).walletAddress, null);
});

test("verified attachment rejects a contract already cataloged under another item regardless of address case", async () => {
  const collection = getAddress("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  const existing = await nft({ contractAddress: collection.toLowerCase() });
  const candidate = await nft({ metadataUri: "ipfs://shared-approved-metadata/" });
  const txHash = collectionReceipt(candidate, collection);
  const response = await deployment.POST(request(`/api/items/${candidate.id}/deployment`, { txHash }), { params: Promise.resolve({ id: candidate.id }) });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /already linked to another collection/);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: candidate.id } })).contractAddress, null);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: existing.id } })).contractAddress, collection.toLowerCase());
});

test("simultaneous receipt claims can attach a contract to only one catalog item", async () => {
  const collection = getAddress("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  const first = await nft({ metadataUri: "ipfs://shared-approved-metadata/" });
  const second = await nft({ metadataUri: "ipfs://shared-approved-metadata/" });
  const firstHash = collectionReceipt(first, collection);
  const secondHash = collectionReceipt(second, collection);
  const responses = await Promise.all([
    deployment.POST(request(`/api/items/${first.id}/deployment`, { txHash: firstHash }), { params: Promise.resolve({ id: first.id }) }),
    deployment.POST(request(`/api/items/${second.id}/deployment`, { txHash: secondHash }), { params: Promise.resolve({ id: second.id }) }),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  assert.equal(await db.item.count({ where: { contractAddress: collection } }), 1);
});

test("only the creator can reschedule an undeployed collection before its opening", async () => {
  const item = await nft({ mintStartTime: new Date(Date.now() + 3_600_000) });
  const payload = { mintStartTime: new Date(Date.now() + 7_200_000).toISOString() };
  const path = `/api/items/${item.id}/mint-time`;
  assert.equal((await mintTime.PATCH(request(path, payload, "anonymous", origin, "PATCH"), { params: Promise.resolve({ id: item.id }) })).status, 401);
  assert.equal((await mintTime.PATCH(request(path, payload, "other", origin, "PATCH"), { params: Promise.resolve({ id: item.id }) })).status, 403);
  assert.equal((await mintTime.PATCH(request(path, payload, "owner", "https://attacker.example", "PATCH"), { params: Promise.resolve({ id: item.id }) })).status, 403);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).mintStartTime?.getTime(), item.mintStartTime?.getTime());
  const response = await mintTime.PATCH(request(path, payload, "owner", origin, "PATCH"), { params: Promise.resolve({ id: item.id }) });
  assert.equal(response.status, 200);
  const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(current.mintStartTime?.toISOString(), payload.mintStartTime);
  assert.equal(current.contractAddress, null);
});

test("deployed and already opened collections keep their mint schedule unchanged", async () => {
  const payload = { mintStartTime: new Date(Date.now() + 7_200_000).toISOString() };
  for (const overrides of [
    { contractAddress: contract, mintStartTime: new Date(Date.now() + 3_600_000) },
    { mintStartTime: new Date(Date.now() - 60_000) },
    { status: "LIVE", mintStartTime: new Date(Date.now() + 3_600_000) },
  ]) {
    const item = await nft(overrides);
    const response = await mintTime.PATCH(request(`/api/items/${item.id}/mint-time`, payload, "owner", origin, "PATCH"), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 409);
    const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(current.mintStartTime?.getTime(), item.mintStartTime?.getTime());
    assert.equal(current.contractAddress, item.contractAddress);
  }
});

test("mint schedules require a bounded request with a valid future date string", async () => {
  const item = await nft();
  for (const payload of [
    {}, { mintStartTime: null }, { mintStartTime: 1 }, { mintStartTime: [] },
    { mintStartTime: {} }, { mintStartTime: "not a date" },
    { mintStartTime: new Date(Date.now() - 60_000).toISOString() },
    { mintStartTime: "x".repeat(4096) },
  ]) {
    const response = await mintTime.PATCH(request(`/api/items/${item.id}/mint-time`, payload, "owner", origin, "PATCH"), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 400);
  }
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).mintStartTime, null);
});

test("a deployment linked during rescheduling prevents the stale schedule write", async () => {
  const item = await nft({ mintStartTime: new Date(Date.now() + 3_600_000) });
  const originalUpdateMany = db.item.updateMany;
  let interleaved = false;
  Object.assign(db.item, { updateMany: async (args: Parameters<typeof originalUpdateMany>[0]) => {
    if (!interleaved) {
      interleaved = true;
      await db.item.update({ where: { id: item.id }, data: { contractAddress: contract, updatedAt: new Date(item.updatedAt.getTime() + 1000) } });
    }
    return originalUpdateMany(args);
  } });
  try {
    const response = await mintTime.PATCH(request(`/api/items/${item.id}/mint-time`, { mintStartTime: new Date(Date.now() + 7_200_000).toISOString() }, "owner", origin, "PATCH"), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 409);
  } finally { Object.assign(db.item, { updateMany: originalUpdateMany }); }
  assert.equal(interleaved, true);
  const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(current.contractAddress, contract);
  assert.equal(current.mintStartTime?.getTime(), item.mintStartTime?.getTime());
});

test("a schedule changed during deployment verification prevents linking the stale contract", async () => {
  const item = await nft({ mintStartTime: new Date(Date.now() + 3_600_000) });
  const txHash = collectionReceipt(item);
  const changedTime = new Date(Date.now() + 7_200_000);
  const { deploymentClient } = await import("../../lib/deploymentVerification");
  const originalReceipt = deploymentClient.getTransactionReceipt;
  let interleaved = false;
  Object.assign(deploymentClient, { getTransactionReceipt: async (args: Parameters<typeof originalReceipt>[0]) => {
    const receipt = await originalReceipt(args);
    if (!interleaved) {
      interleaved = true;
      await db.item.update({ where: { id: item.id }, data: { mintStartTime: changedTime, updatedAt: new Date(item.updatedAt.getTime() + 1000) } });
    }
    return receipt;
  } });
  try {
    const response = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash }), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /settings changed/i);
  } finally { Object.assign(deploymentClient, { getTransactionReceipt: originalReceipt }); }
  assert.equal(interleaved, true);
  const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(current.contractAddress, null);
  assert.equal(current.mintStartTime?.getTime(), changedTime.getTime());
});

test("Art listing links require approved artwork, native USDC price, seller ownership, and cannot be replaced", async () => {
  const item = await db.item.create({ data: { creatorId: ownerUserId, itemType: "WEB2_ART", title: "Woven study", priceUsdc: 25, category: "RUG" } });
  const payload = { txHash: hash() };
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, payload, "anonymous"), { params: Promise.resolve({ id: item.id }) })).status, 401);
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, payload, "other"), { params: Promise.resolve({ id: item.id }) })).status, 403);
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, payload, "owner", "https://attacker.example"), { params: Promise.resolve({ id: item.id }) })).status, 403);
  for (const changes of [{ status: "reverted" }, { to: factory }]) {
    const txHash = listingReceipt(item.id);
    Object.assign(receipts.get(txHash)!, changes);
    assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 400);
  }
  for (const txHash of [listingReceipt("different-art"), listingReceipt(item.id, BigInt(25_000_000))]) assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 400);
  const foreignSeller = listingReceipt(item.id, parseUnits("25", 18), other);
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, { txHash: foreignSeller }), { params: Promise.resolve({ id: item.id }) })).status, 403);
  const txHash = listingReceipt(item.id);
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 200);
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, { txHash }), { params: Promise.resolve({ id: item.id }) })).status, 200);
  const second = listingReceipt(item.id, parseUnits("25", 18), owner, BigInt(2));
  assert.equal((await artListing.POST(request(`/api/items/${item.id}/art-listing`, { txHash: second }), { params: Promise.resolve({ id: item.id }) })).status, 409);
  const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(current.artListingId, "1");
  assert.equal(current.artListingSeller?.toLowerCase(), owner.toLowerCase());
  assert.equal(current.artMarketAddress?.toLowerCase(), market.toLowerCase());
  assert.equal(current.sold, false, "linking a listing does not fabricate a purchase");
});

const delivery = { recipient: "Test Collector", phone: "+234 800 123 4567", addressLine1: "12 Example Street", addressLine2: "", city: "Lagos", region: "Lagos", postalCode: "100001", country: "Nigeria", instructions: "Call on arrival" };
const purchaseEvent = parseAbi(["event ArtPurchased(uint256 indexed listingId,address indexed buyer,uint256 price)"]);
async function purchasedArt() {
  const item = await db.item.create({ data: { creatorId: ownerUserId, itemType: "WEB2_ART", title: "Delivery test", priceUsdc: 25, artListingId: "42", artListingSeller: owner, quantityAvailable: 1 } });
  const txHash = hash();
  const price = parseUnits("25", 18);
  receipts.set(txHash, { status: "success", to: market, from: other, logs: [{ address: market, topics: encodeEventTopics({ abi: purchaseEvent, eventName: "ArtPurchased", args: { listingId: BigInt(42), buyer: other } }), data: encodeAbiParameters([{ type: "uint256" }], [price]) }] });
  settings.set(market.toLowerCase(), { listings: [owner, keccak256(toHex(item.id)), price, other, false] });
  return { item, txHash, params: { params: Promise.resolve({ id: item.id }) } };
}

test("pinned art markets preserve old purchases after the configured market changes", async () => {
  const { item, txHash, params } = await purchasedArt();
  const previousMarket = `0x${"a".repeat(40)}` as Address;
  await db.item.update({ where: { id: item.id }, data: { artMarketAddress: previousMarket } });
  const receipt = receipts.get(txHash)!;
  const originalLogs = receipt.logs as { address: Address; topics: unknown; data: unknown }[];
  settings.set(previousMarket, settings.get(market.toLowerCase())!);
  const path = `/api/items/${item.id}/order`;
  // A receipt from the globally configured market must not satisfy a pinned listing.
  assert.equal((await orderRoute.POST(request(path, { txHash, delivery }, "other"), params)).status, 400);
  receipt.to = previousMarket;
  receipt.logs = originalLogs.map((log) => ({ ...log, address: previousMarket }));
  const response = await orderRoute.POST(request(path, { txHash, delivery }, "other"), params);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).order.marketAddress, previousMarket);
});

test("delivery orders require a bound buyer, valid address and same-origin request before RPC", async () => {
  const { item, txHash, params } = await purchasedArt();
  const path = `/api/items/${item.id}/order`;
  const payload = { txHash, delivery };
  const before = reads;
  assert.equal((await orderRoute.POST(request(path, payload, "anonymous"), params)).status, 401);
  assert.equal((await orderRoute.POST(request(path, payload, "other", "https://attacker.example"), params)).status, 403);
  assert.equal((await orderRoute.POST(request(path, payload, "email"), params)).status, 403);
  assert.equal((await orderRoute.POST(request(path, payload, "owner"), params)).status, 403);
  assert.equal((await orderRoute.POST(request(path, { ...payload, delivery: { ...delivery, addressLine1: "" } }, "other"), params)).status, 400);
  assert.equal((await orderRoute.POST(request(path, { ...payload, delivery: { ...delivery, phone: "not-a-phone" } }, "other"), params)).status, 400);
  assert.equal(reads, before);
  assert.equal(await db.artOrder.count({ where: { itemId: item.id } }), 0);
});

test("purchase verification rejects forged, reverted, foreign-chain and unrelated listing receipts", async () => {
  const { item, txHash, params } = await purchasedArt();
  const path = `/api/items/${item.id}/order`;
  const payload = { txHash, delivery };
  const receipt = receipts.get(txHash)!;
  const original = { ...receipt };
  for (const [change, status] of [[{ status: "reverted" }, 400], [{ to: factory }, 400], [{ from: owner }, 403], [{ logs: [] }, 400]] as const) {
    Object.assign(receipt, original, change);
    assert.equal((await orderRoute.POST(request(path, payload, "other"), params)).status, status);
  }
  Object.assign(receipt, original);
  rpcChainId = 1;
  try { assert.equal((await orderRoute.POST(request(path, payload, "other"), params)).status, 400); }
  finally { rpcChainId = 5042002; }
  const listing = settings.get(market.toLowerCase())!.listings as unknown[];
  listing[1] = keccak256(toHex("different-artwork"));
  assert.equal((await orderRoute.POST(request(path, payload, "other"), params)).status, 400);
  assert.equal(await db.artOrder.count({ where: { itemId: item.id } }), 0);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).sold, false);
});

test("confirmed orders are idempotent and delivery stays private to buyer and creator", async () => {
  const { item, txHash, params } = await purchasedArt();
  const path = `/api/items/${item.id}/order`;
  const response = await orderRoute.POST(request(path, { txHash, delivery }, "other"), params);
  assert.equal(response.status, 200);
  const saved = (await response.json()).order;
  assert.deepEqual(saved.delivery, delivery);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).sold, true);
  assert.equal((await orderRoute.POST(request(path, { txHash, delivery: { ...delivery, city: "Changed" } }, "other"), params)).status, 200);
  assert.equal(await db.artOrder.count({ where: { itemId: item.id } }), 1);
  for (const login of ["owner", "other"]) {
    const result = await orderRoute.GET(request(path, undefined, login), params);
    assert.equal(result.status, 200); assert.deepEqual((await result.json()).order.delivery, delivery);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await orderRoute.GET(request(path, undefined, "anonymous"), params)).status, 401);
  const stranger = await orderRoute.GET(request(path, undefined, "email"), params);
  assert.deepEqual(await stranger.json(), { order: null });
  const publicItem = await detail.GET(request(`/api/items/${item.id}`, undefined, "anonymous"), params);
  assert.ok(!JSON.stringify(await publicItem.json()).includes(delivery.addressLine1));
});

test("mint allowlist registration binds to signed wallets, protects the roster and locks assignments", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const item = await nft(); const context = { params: Promise.resolve({ id: item.id }) }; const path = `/api/items/${item.id}/mint-access`;
  const config = { ultimateStart: new Date(Date.now() + 3600000).toISOString(), fcfsStart: new Date(Date.now() + 7200000).toISOString(), publicStart: new Date(Date.now() + 10800000).toISOString(), ultimateLimit: 1, fcfsLimit: 1, publicLimit: 2, ultimatePrice: "0", fcfsPrice: "1" };
  assert.equal((await access.POST(request(path, { action: "configure", config }, "other"), context)).status, 400);
  assert.equal((await access.POST(request(path, { action: "configure", config }, "anonymous"), context)).status, 401);
  assert.equal((await access.POST(request(path, { action: "configure", config }, "owner", "https://attacker.example"), context)).status, 403);
  assert.equal((await access.POST(request(path, { action: "configure", config }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "register", tier: "ULTIMATE", walletAddress: owner }, "other"), context)).status, 200);
  const plan = await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id }, include: { entries: true } });
  assert.equal(plan.entries[0].walletAddress, other);
  assert.equal(plan.entries[0].tier, "PENDING");
  assert.equal((await access.GET(request(path + "?manage=1", undefined, "other"), context)).status, 403);
  const anonymous = await (await access.GET(request(path, undefined, "anonymous"), context)).json();
  assert.equal(anonymous.entries, undefined); assert.equal(anonymous.entry, null); assert.equal(anonymous.proof, null);
  assert.equal(JSON.stringify(anonymous).includes(other), false);
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [other], tier: "ULTIMATE" }, "other"), context)).status, 400);
  assert.equal((await access.POST(request(path, { action: "freeze" }), context)).status, 400);
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [other], tier: "ULTIMATE" }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "assign", wallets: ["invalid"], tier: "FCFS" }), context)).status, 400);
  assert.equal((await mintTime.PATCH(request(`/api/items/${item.id}/mint-time`, { mintStartTime: config.fcfsStart }, "owner", origin, "PATCH"), context)).status, 409);
  assert.equal((await access.POST(request(path, { action: "freeze" }), context)).status, 200);
  const own = await (await access.GET(request(path, undefined, "other"), context)).json();
  assert.equal(own.entry.tier, "ULTIMATE"); assert.deepEqual(own.proof, []); assert.match(own.plan.root, /^0x[0-9a-f]{64}$/);
  for (const action of ["configure", "assign", "disable", "register"]) assert.equal((await access.POST(request(path, { action, config, wallets: [owner], tier: "FCFS" }), context)).status, 400);
  const publicDetail = await (await detail.GET(request(`/api/items/${item.id}`, undefined, "anonymous"), context)).json();
  assert.equal(publicDetail.item.mintAccessPlan, undefined);
});

async function mintPriceFixture(state: "unlocked" | "missing" | "frozen" | "deployed" | "started" = "unlocked") {
  const token = randomBytes(32).toString("hex");
  const creator = await db.user.create({ data: { email: `price-${token}@example.com`, emailVerifiedAt: new Date() } });
  await db.emailSession.create({ data: { userId: creator.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 600_000) } });
  const config = { ultimateStart: new Date(Date.now() + (state === "started" ? -3600000 : 3600000)).toISOString(), fcfsStart: new Date(Date.now() + 7200000).toISOString(), publicStart: new Date(Date.now() + 10800000).toISOString(), ultimateLimit: 1, fcfsLimit: 2, publicLimit: 2, ultimatePrice: "0.5", fcfsPrice: "1" };
  const item = await nft({ creatorId: creator.id, mintStartTime: new Date(config.ultimateStart), contractAddress: state === "deployed" ? contract : null });
  const plan = state === "missing" ? null : await db.mintAccessPlan.create({ data: { itemId: item.id, config, ...(state === "frozen" ? { frozenAt: new Date(), root: hash() } : {}) } });
  const path = `/api/items/${item.id}/mint-access`;
  const context = { params: Promise.resolve({ id: item.id }) };
  const ownerRequest = (body: unknown, browserOrigin = origin) => new NextRequest(`${origin}${path}`, {
    method: "POST",
    headers: { Origin: browserOrigin, Cookie: `artiq_email_session=${token}`, "X-Artiq-Account-ID": creator.id, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { item, plan, config, path, context, ownerRequest };
}

test("creator setup binds only the current factory build, verified creator wallet and platform terms", async () => {
  const setup = await import("../../app/api/items/[id]/factory-setup/route");
  const artifacts = await import("../../lib/contracts/studio-deployments.json");
  const item = await nft();
  const newFactory = `0x${"7".repeat(40)}` as Address;
  const context = { params: Promise.resolve({ id: item.id }) };
  const path = `/api/items/${item.id}/factory-setup`;
  const txHash = hash();
  const previous = settings.get(factory);
  settings.set(factory, { supportsMintSurcharge: true, mintSurchargeBps: BigInt(200), platformFeeBps: BigInt(250), feeRecipient: market });
  const input = artifacts.default.ArticStudioFactory.bytecode + encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], [market, BigInt(250), BigInt(200)]).slice(2);
  transactions.set(txHash, { hash: txHash, from: owner, to: null, value: BigInt(0), input });
  receipts.set(txHash, { transactionHash: txHash, status: "success", from: owner, to: null, contractAddress: newFactory });
  try {
    assert.equal((await setup.POST(request(path, { txHash }, "anonymous"), context)).status, 401);
    assert.equal((await setup.POST(request(path, { txHash }, "other"), context)).status, 404);
    assert.equal((await setup.POST(request(path, { txHash }, "owner", "https://attacker.example"), context)).status, 403);
    for (const changes of [{ input: "0x6000" }, { from: other }, { to: market }, { value: BigInt(1) }]) {
      const original = transactions.get(txHash)!;
      transactions.set(txHash, { ...original, ...changes });
      assert.equal((await setup.POST(request(path, { txHash }), context)).status, 400);
      transactions.set(txHash, original);
    }
    const response = await setup.POST(request(path, { txHash }), context);
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).deploymentFactory, newFactory);
    assert.equal((await setup.POST(request(path, { txHash }), context)).status, 200, "verifying a confirmed setup is idempotent");
    const prepared = await db.item.findUniqueOrThrow({ where: { id: item.id } });
    const deploymentHash = collectionReceipt(prepared);
    const receipt = receipts.get(deploymentHash)!;
    receipts.set(deploymentHash, { ...receipt, to: newFactory, logs: (receipt.logs as Array<Record<string, unknown>>).map((log) => ({ ...log, address: newFactory })) });
    settings.set(newFactory, { supportsMintSurcharge: true, mintSurchargeBps: BigInt(200), supportsMintPhases: false });
    const deployed = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: deploymentHash }), context);
    assert.equal(deployed.status, 200, JSON.stringify(await deployed.json()));
    assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).deploymentFactory, newFactory);
    assert.equal((await setup.POST(request(path, { txHash }), context)).status, 409, "a deployed collection cannot switch its factory");
  } finally {
    if (previous) settings.set(factory, previous); else settings.delete(factory);
    settings.delete(newFactory);
  }
});

test("creators edit Ultimate and FCFS prices independently without changing the public price", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { item, plan, config, path, context, ownerRequest } = await mintPriceFixture();
  let expected = { ...config };
  for (const [tier, key, price] of [["ULTIMATE", "ultimatePrice", "0.25"], ["FCFS", "fcfsPrice", "1.75"], ["ULTIMATE", "ultimatePrice", "0"], ["FCFS", "fcfsPrice", "2.5"]] as const) {
    const response = await access.POST(ownerRequest({ action: "price", tier, price, config: { ...config, publicLimit: 99 }, mintPriceUsdc: 999 }), context);
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    expected = { ...expected, [key]: price };
    const stored = await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } });
    assert.deepEqual(stored.config, expected);
    assert.equal(stored.id, plan!.id);
    assert.equal(stored.frozenAt, null); assert.equal(stored.root, null);
    const currentItem = await db.item.findUniqueOrThrow({ where: { id: item.id } });
    const { updatedAt: _before, ...before } = item;
    const { updatedAt: _after, ...after } = currentItem;
    assert.deepEqual(after, before, "phase price edits preserve the public price and other approved item fields");
  }
  const saved = await (await access.GET(request(path, undefined, "anonymous"), context)).json();
  assert.deepEqual(saved.plan.config, expected);
});

test("creators edit Public independently and collection details expose the saved price", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { item, plan, config, context, ownerRequest } = await mintPriceFixture();
  for (const price of ["1.234567", "4", "1"]) {
    const response = await access.POST(ownerRequest({ action: "price", tier: "PUBLIC", price, config: { ...config, publicLimit: 99 }, mintPriceUsdc: 999 }), context);
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    const current = await db.item.findUniqueOrThrow({ where: { id: item.id } });
    const { updatedAt: _before, mintPriceUsdc: _oldPrice, ...before } = item;
    const { updatedAt: _after, mintPriceUsdc: _newPrice, ...after } = current;
    assert.equal(current.mintPriceUsdc, Number(price));
    assert.ok(current.updatedAt > item.updatedAt, "price changes invalidate in-flight deployment verification");
    assert.deepEqual(after, before, "only the public price and revision change");
    assert.deepEqual(await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } }), plan);
    const body = await (await detail.GET(request(`/api/items/${item.id}`, undefined, "anonymous"), context)).json();
    assert.equal(body.item.mintPriceUsdc, Number(price));
  }
});

test("public-only collections accept free and six-decimal prices without requiring phase settings", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { item, context, ownerRequest } = await mintPriceFixture("missing");
  for (const price of ["0", "0.000001", "1.25", "1000000"]) {
    const response = await access.POST(ownerRequest({ action: "price", tier: "PUBLIC", price }), context);
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).mintPriceUsdc, Number(price));
    assert.equal(await db.mintAccessPlan.findUnique({ where: { itemId: item.id } }), null);
  }
});

test("deployment verification uses the edited Public price and rejects the previous price", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const item = await nft();
  const context = { params: Promise.resolve({ id: item.id }) };
  const response = await access.POST(request(`/api/items/${item.id}/mint-access`, { action: "price", tier: "PUBLIC", price: "1.234567" }), context);
  assert.equal(response.status, 200);
  const staleHash = collectionReceipt(item);
  assert.equal((await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: staleHash }), context)).status, 400);
  const updated = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  const currentHash = collectionReceipt(updated);
  const registered = await deployment.POST(request(`/api/items/${item.id}/deployment`, { txHash: currentHash }), context);
  assert.equal(registered.status, 200, JSON.stringify(await registered.json()));
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).mintPriceUsdc, 1.234567);
});

test("phase setup saves Public and the whitelist prices atomically", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  for (const state of ["missing", "unlocked"] as const) {
    const { item, config, context, ownerRequest } = await mintPriceFixture(state);
    const updated = { ...config, ultimatePrice: "0.25", fcfsPrice: "0.5" };
    const response = await access.POST(ownerRequest({ action: "configure", config: updated, publicPrice: "0.75" }), context);
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).mintPriceUsdc, 0.75);
    assert.deepEqual((await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } })).config, updated);
  }
});

test("invalid Public prices and phase settings leave both saved prices and configuration unchanged", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { item, plan, config, context, ownerRequest } = await mintPriceFixture();
  for (const price of [1, null, "", "-1", "NaN", "1e-3", "0.1234567", "1000001", "0.499999"]) {
    for (const action of ["price", "configure"]) {
      const payload = action === "price" ? { action, tier: "PUBLIC", price } : { action, config, publicPrice: price };
      const response = await access.POST(ownerRequest(payload), context);
      assert.equal(response.status, 400, JSON.stringify({ payload, response: await response.json() }));
    }
  }
  const response = await access.POST(ownerRequest({ action: "configure", config: { ...config, publicLimit: 99 }, publicPrice: "5" }), context);
  assert.equal(response.status, 400);
  assert.deepEqual(await db.item.findUniqueOrThrow({ where: { id: item.id } }), item);
  assert.deepEqual(await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } }), plan);
});

test("phase price edits reject anonymous callers, other creators and foreign origins", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { item, config, path, context, ownerRequest } = await mintPriceFixture();
  for (const tier of ["ULTIMATE", "PUBLIC"]) {
    const payload = { action: "price", tier, price: "1" };
    assert.equal((await access.POST(request(path, payload, "anonymous"), context)).status, 401);
    assert.equal((await access.POST(request(path, payload, "other"), context)).status, 400);
    assert.equal((await access.POST(ownerRequest(payload, "https://attacker.example"), context)).status, 403);
  }
  assert.deepEqual((await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } })).config, config);
  assert.deepEqual(await db.item.findUniqueOrThrow({ where: { id: item.id } }), item);
});

test("phase price edits reject invalid tiers, malformed amounts and prices below the guaranteed floor", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { item, config, context, ownerRequest } = await mintPriceFixture();
  for (const payload of [
    { tier: "public", price: "1" }, { tier: "ultimate", price: "1" }, { price: "1" },
    { tier: "ULTIMATE", price: 1 }, { tier: "ULTIMATE", price: "" }, { tier: "ULTIMATE", price: "-0.1" },
    { tier: "ULTIMATE", price: "NaN" }, { tier: "ULTIMATE", price: "1e-3" }, { tier: "FCFS", price: "0.1234567" },
    { tier: "ULTIMATE", price: "2.500001" }, { tier: "FCFS", price: "0.499999" }, { tier: "FCFS" },
  ]) {
    const response = await access.POST(ownerRequest({ action: "price", ...payload }), context);
    assert.equal(response.status, 400, JSON.stringify({ payload, response: await response.json() }));
  }
  assert.deepEqual((await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } })).config, config);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).mintPriceUsdc, item.mintPriceUsdc);
});

test("phase prices require an existing unlocked and undeployed mint plan before Ultimate opens", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  for (const state of ["missing", "frozen", "deployed", "started"] as const) {
    const { item, plan, context, ownerRequest } = await mintPriceFixture(state);
    for (const tier of ["ULTIMATE", "FCFS"]) {
      const response = await access.POST(ownerRequest({ action: "price", tier, price: "0" }), context);
      assert.equal(response.status, 400, JSON.stringify({ state, response: await response.json() }));
    }
    assert.deepEqual(await db.mintAccessPlan.findUnique({ where: { itemId: item.id } }), plan);
    assert.deepEqual(await db.item.findUniqueOrThrow({ where: { id: item.id } }), item);
  }
});

test("Public price changes are rejected after locking, deployment or the first mint phase opens", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  for (const state of ["frozen", "deployed", "started"] as const) {
    const { item, plan, context, ownerRequest } = await mintPriceFixture(state);
    const response = await access.POST(ownerRequest({ action: "price", tier: "PUBLIC", price: "1.25" }), context);
    assert.equal(response.status, 400, JSON.stringify({ state, response: await response.json() }));
    assert.deepEqual(await db.item.findUniqueOrThrow({ where: { id: item.id } }), item);
    assert.deepEqual(await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } }), plan);
  }
});

test("deployment requires the exact locked allowlist and phase settings on-chain", async () => {
  const { onchainMintConfig, mintTree } = await import("../../lib/mintAccess");
  const config = { ultimateStart: new Date(Date.now() + 3600000).toISOString(), fcfsStart: new Date(Date.now() + 7200000).toISOString(), publicStart: new Date(Date.now() + 10800000).toISOString(), ultimateLimit: 1, fcfsLimit: 1, publicLimit: 2, ultimatePrice: "0", fcfsPrice: "1" };
  const item = await nft({ mintStartTime: new Date(config.ultimateStart) }); const path = `/api/items/${item.id}/deployment`; const context = { params: Promise.resolve({ id: item.id }) };
  const root = mintTree(item.id, [{ walletAddress: other, tier: "ULTIMATE" }]).root;
  const plan = await db.mintAccessPlan.create({ data: { itemId: item.id, config, root, frozenAt: new Date() } });
  const txHash = collectionReceipt(item);
  settings.set(factory.toLowerCase(), { ...settings.get(factory.toLowerCase()), supportsMintPhases: true });
  settings.get(contract.toLowerCase())!.phasesEnabled = false;
  const expected = Object.values(onchainMintConfig(item.id, root, config));
  settings.get(contract.toLowerCase())!.mintPhases = expected;
  assert.equal((await deployment.POST(request(path, { txHash }), context)).status, 400);
  settings.get(contract.toLowerCase())!.phasesEnabled = true;
  settings.get(contract.toLowerCase())!.mintPhases = [hash(), ...expected.slice(1)];
  assert.equal((await deployment.POST(request(path, { txHash }), context)).status, 400);
  settings.get(contract.toLowerCase())!.mintPhases = expected;
  await db.mintAccessPlan.update({ where: { id: plan.id }, data: { frozenAt: null } });
  assert.equal((await deployment.POST(request(path, { txHash }), context)).status, 400);
  await db.mintAccessPlan.update({ where: { id: plan.id }, data: { frozenAt: new Date() } });
  const response = await deployment.POST(request(path, { txHash }), context);
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).deploymentFactory?.toLowerCase(), factory);
  settings.delete(factory.toLowerCase());
});

test("locking rejects oversubscribed Ultimate guarantees and allows a fully backed allocation", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const item = await nft({ maxSupply: 2, maxPerWallet: 2 }); const context = { params: Promise.resolve({ id: item.id }) }; const path = `/api/items/${item.id}/mint-access`;
  const config = { ultimateStart: new Date(Date.now() + 3600000).toISOString(), fcfsStart: new Date(Date.now() + 7200000).toISOString(), publicStart: new Date(Date.now() + 10800000).toISOString(), ultimateLimit: 2, fcfsLimit: 1, publicLimit: 1, ultimatePrice: "0", fcfsPrice: "1" };
  assert.equal((await access.POST(request(path, { action: "configure", config }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [owner, other], tier: "ULTIMATE" }), context)).status, 200);
  const rejected = await access.POST(request(path, { action: "freeze" }), context);
  assert.equal(rejected.status, 400); assert.match((await rejected.json()).error, /require 4 tokens/);
  assert.equal((await db.mintAccessPlan.findUniqueOrThrow({ where: { itemId: item.id } })).frozenAt, null);
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [other], tier: "FCFS" }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "freeze" }), context)).status, 200);
});

async function managedMintFixture() {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { mintTree, onchainMintConfig } = await import("../../lib/mintAccess");
  const config = { ultimateStart: new Date(Date.now() + 3_600_000).toISOString(), fcfsStart: new Date(Date.now() + 7_200_000).toISOString(), publicStart: new Date(Date.now() + 10_800_000).toISOString(), ultimateLimit: 1, fcfsLimit: 1, publicLimit: 2, ultimatePrice: "0.5", fcfsPrice: "3" };
  const item = await nft({ maxSupply: 10, mintedCount: 0, maxPerWallet: 2, mintStartTime: new Date(config.ultimateStart), contractAddress: contract, deploymentFactory: factory });
  const entries = [{ walletAddress: owner, tier: "ULTIMATE", requestedTier: "ULTIMATE" }, { walletAddress: other, tier: "FCFS", requestedTier: "FCFS" }];
  const root = mintTree(item.id, entries).root;
  const plan = await db.mintAccessPlan.create({ data: { itemId: item.id, config, root, frozenAt: new Date(), entries: { create: entries } } });
  const state = { supportsMintManagement: true, owner, registry: factory, collectionCreator: owner, maxSupply: BigInt(10), totalMinted: BigInt(0), mintStartTime: BigInt(Math.floor(Date.parse(config.ultimateStart) / 1000)), mintClosed: false, guaranteedAllocation: BigInt(1), mintPhases: Object.values(onchainMintConfig(item.id, root, config)) };
  settings.set(contract.toLowerCase(), state);
  const path = `/api/items/${item.id}/mint-access`;
  const context = { params: Promise.resolve({ id: item.id }) };
  return { access, item, plan, config, entries, root, state, path, context };
}

const managementEvents = parseAbi([
  "event AllowlistRootUpdated(bytes32 indexed previousRoot,bytes32 indexed root,uint256 guaranteedAllocation)",
  "event MaxSupplyReduced(uint256 previousSupply,uint256 maxSupply)",
  "event MintingClosed()",
]);

test("deployed whitelist edits stay private and preserve live proofs until an owner receipt activates the exact root", async () => {
  const { access, item, plan, config, root, state, path, context } = await managedMintFixture();
  const addedWallet = "0x7777777777777777777777777777777777777777";
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [addedWallet], tier: "ULTIMATE" }), context)).status, 200);
  let saved = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { entries: true } });
  assert.equal(saved.root, root);
  assert.equal(saved.entries.length, 2, "staging never alters the live roster");
  const publicResponse = await (await access.GET(request(path, undefined, "anonymous"), context)).json();
  assert.deepEqual(publicResponse.plan.config, config);
  assert.equal(publicResponse.pendingUpdate, undefined);
  assert.equal(JSON.stringify(publicResponse).includes(addedWallet), false);
  const manage = await (await access.GET(request(path + "?manage=1"), context)).json();
  const pending = manage.pendingUpdate;
  assert.equal(pending.guaranteedAllocation, 2);
  assert.equal(pending.entries.length, 3);
  assert.equal(manage.plan.guaranteedAllocation, 1);
  const txHash = hash();
  receipts.set(txHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "AllowlistRootUpdated", args: { previousRoot: root, root: pending.root } }), data: encodeAbiParameters([{ type: "uint256" }], [BigInt(2)]) }] });
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 400, "a receipt alone cannot activate a root absent from current chain state");
  state.mintPhases[0] = pending.root;
  state.guaranteedAllocation = BigInt(2);
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 200, "retrying the confirmed activation is idempotent");
  saved = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { entries: true } });
  assert.equal(saved.root, pending.root);
  assert.equal(saved.entries.length, 3);
  assert.equal((await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate, null);
  const live = await (await access.GET(request(path, undefined, "other"), context)).json();
  const { mintLeaf, hashPair } = await import("../../lib/mintAccess");
  assert.equal(live.proof.reduce(hashPair, mintLeaf(item.id, other, "FCFS")), pending.root);
});

test("deployed whitelist staging requires creator ownership, a managed contract, the original factory and an unopened guaranteed phase", async () => {
  const { access, plan, state, path, context } = await managedMintFixture();
  const payload = { action: "assign", wallets: [owner], tier: "FCFS" };
  const before = reads;
  assert.equal((await access.POST(request(path, payload, "anonymous"), context)).status, 401);
  assert.equal((await access.POST(request(path, payload, "other"), context)).status, 400);
  assert.equal((await access.POST(request(path, payload, "owner", "https://attacker.example"), context)).status, 403);
  assert.equal(reads, before);
  state.supportsMintManagement = false;
  assert.equal((await access.POST(request(path, payload), context)).status, 400);
  state.supportsMintManagement = true;
  state.owner = other;
  assert.equal((await access.POST(request(path, payload), context)).status, 403);
  state.owner = owner;
  state.registry = market;
  assert.equal((await access.POST(request(path, payload), context)).status, 400);
  state.registry = factory;
  state.mintPhases[2] = BigInt(Math.floor(Date.now() / 1000));
  assert.equal((await access.POST(request(path, payload), context)).status, 400);
  assert.deepEqual((await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id } })).config, plan.config);
});

test("an older published whitelist draft remains recoverable while a newer private draft is staged", async () => {
  const { access, plan, root, state, path, context } = await managedMintFixture();
  const firstWallet = "0x7777777777777777777777777777777777777777";
  const nextWallet = "0x8888888888888888888888888888888888888888";
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [firstWallet], tier: "ULTIMATE" }), context)).status, 200);
  const first = (await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate;
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [nextWallet], tier: "FCFS" }), context)).status, 200);
  const latest = (await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate;
  const txHash = hash();
  receipts.set(txHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "AllowlistRootUpdated", args: { previousRoot: root, root: first.root } }), data: encodeAbiParameters([{ type: "uint256" }], [BigInt(first.guaranteedAllocation)]) }] });
  state.mintPhases[0] = first.root; state.guaranteedAllocation = BigInt(first.guaranteedAllocation);
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 200);
  const saved = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { entries: true } });
  assert.equal(saved.root, first.root);
  assert.equal(saved.entries.some((entry) => entry.walletAddress === firstWallet), true);
  assert.equal(saved.entries.some((entry) => entry.walletAddress === nextWallet), false);
  assert.deepEqual((await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate, latest);
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 200, "recovery stays idempotent while the next draft is pending");
  const publicBody = await (await access.GET(request(path, undefined, "anonymous"), context)).json();
  assert.equal(JSON.stringify(publicBody).includes(nextWallet), false);
  assert.equal(JSON.stringify(publicBody).includes("pendingAllowlistHistory"), false);
});

test("consecutive on-chain whitelist updates can recover directly to the current saved root", async () => {
  const { access, plan, state, path, context } = await managedMintFixture();
  assert.equal((await access.POST(request(path, { action: "assign", wallets: ["0x7777777777777777777777777777777777777777"], tier: "ULTIMATE" }), context)).status, 200);
  const first = (await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate;
  assert.equal((await access.POST(request(path, { action: "assign", wallets: ["0x8888888888888888888888888888888888888888"], tier: "FCFS" }), context)).status, 200);
  const latest = (await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate;
  state.mintPhases[0] = latest.root; state.guaranteedAllocation = BigInt(latest.guaranteedAllocation);
  const txHash = hash();
  receipts.set(txHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "AllowlistRootUpdated", args: { previousRoot: first.root, root: latest.root } }), data: encodeAbiParameters([{ type: "uint256" }], [BigInt(latest.guaranteedAllocation)]) }] });
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 200);
  const saved = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { entries: true } });
  assert.equal(saved.root, latest.root); assert.equal(saved.entries.length, 4);
  assert.equal((await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate, null);
});

test("discarding a whitelist draft keeps its already-submitted transaction recoverable", async () => {
  const { access, plan, root, state, path, context } = await managedMintFixture();
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [other], tier: "ULTIMATE" }), context)).status, 200);
  const pending = (await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate;
  assert.equal((await access.POST(request(path, { action: "discard-allowlist" }), context)).status, 200);
  assert.equal((await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate, null);
  state.mintPhases[0] = pending.root; state.guaranteedAllocation = BigInt(pending.guaranteedAllocation);
  const txHash = hash();
  receipts.set(txHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "AllowlistRootUpdated", args: { previousRoot: root, root: pending.root } }), data: encodeAbiParameters([{ type: "uint256" }], [BigInt(pending.guaranteedAllocation)]) }] });
  assert.equal((await access.POST(request(path, { action: "activate-allowlist", txHash }), context)).status, 200);
  assert.equal((await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id } })).root, pending.root);
});

test("the retained whitelist version bound rejects a new draft without deleting recoverable snapshots", async () => {
  const { access, item, plan, config, path, context } = await managedMintFixture();
  const { MAX_MINT_ALLOWLIST_VERSIONS, mintTree } = await import("../../lib/mintAccess");
  const versions = Array.from({ length: MAX_MINT_ALLOWLIST_VERSIONS }, (_, index) => {
    const entries = [{ walletAddress: `0x${(index + 100).toString(16).padStart(40, "0")}`, tier: "ULTIMATE", requestedTier: "ULTIMATE" }];
    return { root: mintTree(item.id, entries).root, guaranteedAllocation: 1, entries };
  });
  await db.mintAccessPlan.update({ where: { id: plan.id }, data: { config: { ...config, pendingAllowlistHistory: versions } } });
  const response = await access.POST(request(path, { action: "assign", wallets: [owner], tier: "FCFS" }), context);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /retains 32 whitelist versions/);
  const saved = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id } });
  assert.deepEqual(saved.config, { ...config, pendingAllowlistHistory: versions });
});

test("whitelist activation rejects reverted, foreign-wallet, foreign-contract, foreign-chain and fake-emitter receipts", async () => {
  const { access, root, state, path, context } = await managedMintFixture();
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [other], tier: "ULTIMATE" }), context)).status, 200);
  const pending = (await (await access.GET(request(path + "?manage=1"), context)).json()).pendingUpdate;
  state.mintPhases[0] = pending.root;
  state.guaranteedAllocation = BigInt(2);
  const txHash = hash();
  const receipt = { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "AllowlistRootUpdated", args: { previousRoot: root, root: pending.root } }), data: encodeAbiParameters([{ type: "uint256" }], [BigInt(2)]) }] };
  const payload = { action: "activate-allowlist", txHash };
  for (const change of [{ status: "reverted" }, { from: other }, { to: market }, { logs: [] }, { logs: receipt.logs.map((log) => ({ ...log, address: other })) }]) {
    receipts.set(txHash, { ...receipt, ...change });
    assert.equal((await access.POST(request(path, payload), context)).status, 400);
  }
  receipts.set(txHash, receipt);
  rpcChainId = 1;
  try { assert.equal((await access.POST(request(path, payload), context)).status, 400); }
  finally { rpcChainId = 5042002; }
  assert.equal((await access.POST(request(path, { action: "discard-allowlist" }), context)).status, 400, "an already-published root cannot be discarded before activation");
  assert.equal((await access.POST(request(path, payload), context)).status, 200);
});

test("supply reductions before deployment preserve series metadata and cannot underfund guaranteed wallets", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const item = await nft({ maxSupply: 3, imageCount: 3, maxPerWallet: 3 });
  await db.collectionImage.createMany({ data: [1, 2, 3].map((position) => ({ itemId: item.id, position, filename: `image-${position}.png`, imageUrl: `/image-${position}.png` })) });
  const path = `/api/items/${item.id}/mint-access`; const context = { params: Promise.resolve({ id: item.id }) };
  assert.equal((await access.POST(request(path, { action: "reduce-supply", maxSupply: 2 }, "other"), context)).status, 400);
  assert.equal((await access.POST(request(path, { action: "reduce-supply", maxSupply: 2 }), context)).status, 200);
  const saved = await db.item.findUniqueOrThrow({ where: { id: item.id }, include: { collectionImages: { orderBy: { position: "asc" } } } });
  assert.equal(saved.maxSupply, 2); assert.equal(saved.maxPerWallet, 2); assert.equal(saved.imageCount, 3);
  assert.deepEqual(saved.collectionImages.map((image) => image.position), [1, 2, 3]);
  const config = { ultimateStart: new Date(Date.now() + 3_600_000).toISOString(), fcfsStart: new Date(Date.now() + 7_200_000).toISOString(), publicStart: new Date(Date.now() + 10_800_000).toISOString(), ultimateLimit: 1, fcfsLimit: 1, publicLimit: 1, ultimatePrice: "0", fcfsPrice: "1" };
  assert.equal((await access.POST(request(path, { action: "configure", config }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "assign", wallets: [owner, other], tier: "ULTIMATE" }), context)).status, 200);
  const blocked = await access.POST(request(path, { action: "reduce-supply", maxSupply: 1 }), context);
  assert.equal(blocked.status, 400); assert.match((await blocked.json()).error, /require 2 tokens/);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).maxSupply, 2);
});

test("an undeployed locked roster can reduce supply without stranding its phase limits", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { mintTree } = await import("../../lib/mintAccess");
  const item = await nft({ maxSupply: 10, maxPerWallet: 10 });
  const config = { ultimateStart: new Date(Date.now() + 3_600_000).toISOString(), fcfsStart: new Date(Date.now() + 7_200_000).toISOString(), publicStart: new Date(Date.now() + 10_800_000).toISOString(), ultimateLimit: 2, fcfsLimit: 10, publicLimit: 10, ultimatePrice: "0", fcfsPrice: "1" };
  const entries = [{ walletAddress: owner, tier: "ULTIMATE" }];
  const root = mintTree(item.id, entries).root;
  const plan = await db.mintAccessPlan.create({ data: { itemId: item.id, config, root, frozenAt: new Date(), entries: { create: entries } } });
  const path = `/api/items/${item.id}/mint-access`; const context = { params: Promise.resolve({ id: item.id }) };
  assert.equal((await access.POST(request(path, { action: "reduce-supply", maxSupply: 3 }), context)).status, 200);
  const saved = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id } });
  assert.equal(saved.root, root); assert.ok(saved.frozenAt);
  assert.deepEqual(saved.config, { ...config, fcfsLimit: 3, publicLimit: 3 });
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: item.id } })).maxPerWallet, 3);
});

test("only the creator can unlock an undeployed legacy schedule and replace it with one-hour mint windows", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const { mintTree } = await import("../../lib/mintAccess");
  const legacy = { ultimateStart: new Date(Date.now() - 3_600_000).toISOString(), fcfsStart: new Date(Date.now() - 3_000_000).toISOString(), publicStart: new Date(Date.now() - 2_400_000).toISOString(), ultimateLimit: 1, fcfsLimit: 1, publicLimit: 2, ultimatePrice: "0", fcfsPrice: "1" };
  const item = await nft({ mintStartTime: new Date(legacy.ultimateStart) });
  const entries = [{ walletAddress: owner, tier: "ULTIMATE" }];
  const root = mintTree(item.id, entries).root;
  const plan = await db.mintAccessPlan.create({ data: { itemId: item.id, config: legacy, root, frozenAt: new Date(), entries: { create: entries } } });
  const path = `/api/items/${item.id}/mint-access`; const context = { params: Promise.resolve({ id: item.id }) };
  assert.equal((await access.POST(request(path, { action: "unfreeze" }, "anonymous"), context)).status, 401);
  assert.equal((await access.POST(request(path, { action: "unfreeze" }, "other"), context)).status, 400);
  assert.equal((await access.POST(request(path, { action: "unfreeze" }, "owner", "https://attacker.example"), context)).status, 403);
  assert.equal((await access.POST(request(path, { action: "unfreeze" }), context)).status, 200, "an expired undeployed schedule can still be repaired");
  const unlocked = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { entries: true } });
  assert.equal(unlocked.root, null); assert.equal(unlocked.frozenAt, null); assert.equal(unlocked.entries.length, 1);
  assert.ok((await db.item.findUniqueOrThrow({ where: { id: item.id } })).updatedAt > item.updatedAt, "unlock invalidates any deployment verification started with the old settings");
  const config = { ...legacy, ultimateStart: new Date(Date.now() + 3_600_000).toISOString(), fcfsStart: new Date(Date.now() + 7_200_000).toISOString(), publicStart: new Date(Date.now() + 10_800_000).toISOString() };
  assert.equal((await access.POST(request(path, { action: "configure", config }), context)).status, 200);
  assert.equal((await access.POST(request(path, { action: "freeze" }), context)).status, 200);
  const locked = await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id } });
  assert.deepEqual(locked.config, config); assert.equal(locked.root, root); assert.ok(locked.frozenAt);
  await db.item.update({ where: { id: item.id }, data: { contractAddress: contract } });
  assert.equal((await access.POST(request(path, { action: "unfreeze" }), context)).status, 400, "deployed settings remain immutable");
  assert.ok((await db.mintAccessPlan.findUniqueOrThrow({ where: { id: plan.id } })).frozenAt);
  const noPlan = await nft();
  assert.equal((await access.POST(request(`/api/items/${noPlan.id}/mint-access`, { action: "unfreeze" }), { params: Promise.resolve({ id: noPlan.id }) })).status, 400);
});

test("confirmed creator supply reduction and closure sync only verified chain values and remain retryable", async () => {
  const { access, item, state, path, context } = await managedMintFixture();
  state.totalMinted = BigInt(3); state.maxSupply = BigInt(5);
  const txHash = hash();
  receipts.set(txHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "MaxSupplyReduced" }), data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(10), BigInt(5)]) }] });
  const payload = { action: "sync-management", txHash, maxSupply: 999, mintedCount: 0, status: "MINTED_OUT" };
  assert.equal((await access.POST(request(path, payload, "other"), context)).status, 400);
  assert.equal((await access.POST(request(path, payload), context)).status, 200);
  assert.equal((await access.POST(request(path, payload), context)).status, 200);
  let saved = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(saved.maxSupply, 5); assert.equal(saved.mintedCount, 3); assert.equal(saved.status, "UPCOMING");
  state.mintClosed = true;
  const closeHash = hash();
  receipts.set(closeHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "MintingClosed" }), data: "0x" }] });
  assert.equal((await access.POST(request(path, { action: "sync-management", txHash: closeHash }), context)).status, 200);
  saved = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(saved.status, "CLOSED"); assert.equal(saved.mintedCount, 3);
});

test("a stale management snapshot cannot reopen a creator-closed mint using an earlier reduction receipt", async () => {
  const { access, item, state, path, context } = await managedMintFixture();
  await db.item.update({ where: { id: item.id }, data: { maxSupply: 5, mintedCount: 3, status: "CLOSED" } });
  state.maxSupply = BigInt(5); state.totalMinted = BigInt(3); state.mintClosed = false;
  const txHash = hash();
  receipts.set(txHash, { status: "success", from: owner, to: contract, blockNumber: BigInt(999), logs: [{ address: contract, topics: encodeEventTopics({ abi: managementEvents, eventName: "MaxSupplyReduced" }), data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(10), BigInt(5)]) }] });
  const response = await access.POST(request(path, { action: "sync-management", txHash }), context);
  assert.equal(response.status, 503, "a provider snapshot predating closure must be retried");
  const saved = await db.item.findUniqueOrThrow({ where: { id: item.id } });
  assert.equal(saved.status, "CLOSED");
  assert.equal(saved.maxSupply, 5); assert.equal(saved.mintedCount, 3);
});

test("daily discovery returns published work only and never exposes identity or delivery fields", async () => {
  const discovery = await import("../../app/api/discovery/route");
  const first = await discovery.GET(request("/api/discovery")); const second = await discovery.GET(request("/api/discovery"));
  assert.equal(first.status, 200); assert.equal(first.headers.get("cache-control"), "public, max-age=0, s-maxage=30, stale-while-revalidate=30");
  const body = await first.json(); assert.deepEqual(await second.json(), body);
  assert.match(body.day, /^\d{4}-\d{2}-\d{2}$/); assert.ok(body.items.length);
  for (const item of body.items) {
    assert.deepEqual(Object.keys(item).sort(), ["creationMethod", "creator", "id", "imageUrl", "itemType", "title"]);
    assert.deepEqual(Object.keys(item.creator).sort(), ["id", "username", "walletAddress"]);
    assert.ok(await db.item.findUnique({ where: { id: item.id } }));
  }
  assert.equal(JSON.stringify(body).includes("private@example.com"), false);
});


test("mint-access returns a sanitized service error when the database fails", async () => {
  const access = await import("../../app/api/items/[id]/mint-access/route");
  const item = await nft();
  const marker = "synthetic-private-database-credential-regression";
  const delegate = db.item;
  const original = delegate.findFirst;
  delegate.findFirst = () => { throw new Error(`Database connection failed: ${marker}`); };
  try {
    const response = await access.POST(request(`/api/items/${item.id}/mint-access`, { action: "freeze" }), { params: Promise.resolve({ id: item.id }) });
    assert.equal(response.status, 503);
    const body = await response.text();
    assert.equal(body.includes(marker), false);
    assert.match(body, /Could not update mint access/);
  } finally { delegate.findFirst = original; }
});
