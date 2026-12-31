import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { createPublicClient, getAddress, http, isAddress, TransactionReceiptNotFoundError, type Address, type Hash } from "viem";
import { arcChain } from "../lib/arcConfig";
import { databaseConfiguration } from "../lib/databaseConfig";
import { postgresConnectionConfiguration } from "../lib/databaseTls";
import { canonicalAppOrigin } from "../lib/itemMetadata";
import { COLLECTION_CREATION_FEE } from "../lib/protocol";
import { showcaseCreators, showcaseItems } from "../prisma/seedCatalog";
import { liveShowcaseDescription, showcaseCollectionPlan, showcaseFactoryTransaction, showcaseFeeTransaction, showcaseMintTransaction, showcaseNftIds, verifiedShowcaseTransaction, verifyShowcaseCollection, verifyShowcaseFactory, type ActivationTransaction, type ShowcaseActivationItem } from "../lib/showcaseActivation";

type Progress = { feeHash?: Hash; deploymentHash?: Hash; address?: Address };
type Journal = { version: number; origin: string; owner?: Address; ownerUserId?: string; factoryHash?: Hash; factory?: Address; requested?: string; items: Record<string, Progress> };
type Row = ShowcaseActivationItem & { creatorWallet: string | null; creatorPrivy: string | null; creatorEmail: string | null; hasSubmission: boolean; hasPlan: boolean; paymentHash: string | null; paymentOwner: string | null; paymentAmount: string | null; paymentPayer: string | null };
const config = databaseConfiguration();
if (config.provider !== "postgresql" || arcChain.id !== 5042002) throw new Error("This activation tool requires the hosted catalog and Arc Testnet.");
const origin = canonicalAppOrigin();
const recipientValue = process.env.FEE_RECIPIENT_ADDRESS || process.env.NEXT_PUBLIC_PLATFORM_FEE_RECIPIENT || "";
if (!isAddress(recipientValue)) throw new Error("Configure the existing platform fee wallet.");
const recipient = getAddress(recipientValue);
const journalPath = process.env.ARTIQ_SHOWCASE_JOURNAL || "/tmp/artic-showcase-activation.json";
const journal: Journal = existsSync(journalPath) ? JSON.parse(readFileSync(journalPath, "utf8")) : { version: 1, origin, items: {} };
if (journal.version !== 1 || journal.origin !== origin || !journal.items) throw new Error("The saved activation belongs to a different configuration.");
const pool = new Pool({ ...postgresConnectionConfiguration(config.url), max: 2, connectionTimeoutMillis: 10_000, statement_timeout: 15_000, options: `-c search_path=${config.postgresSchema}` });
const rpc = createPublicClient({ chain: arcChain, transport: http(undefined, { timeout: 12_000, retryCount: 0 }) });
const port = 3038;
const localOrigin = `http://127.0.0.1:${port}`;
const token = randomBytes(32).toString("hex");
let active: { key: string; transaction: ActivationTransaction; label: string } | undefined;
let working = false;
let backedUp = false;
function save() { writeFileSync(`${journalPath}.pending`, JSON.stringify(journal, null, 2), { mode: 0o600 }); renameSync(`${journalPath}.pending`, journalPath); }
const itemSelect = 'SELECT i.*,u."walletAddress" AS "creatorWallet",u."privyId" AS "creatorPrivy",u.email AS "creatorEmail",EXISTS(SELECT 1 FROM "Submission" s WHERE s."itemId"=i.id) AS "hasSubmission",EXISTS(SELECT 1 FROM "MintAccessPlan" p WHERE p."itemId"=i.id) AS "hasPlan",p."txHash" AS "paymentHash",p."ownerUserId" AS "paymentOwner",p.amount AS "paymentAmount",p."payerWallet" AS "paymentPayer" FROM "Item" i JOIN "User" u ON u.id=i."creatorId" LEFT JOIN "CollectionCreationPayment" p ON p."itemId"=i.id';
async function rows(client: Pick<Pool, "query"> | PoolClient = pool): Promise<Row[]> { return (await client.query(`${itemSelect} WHERE i.id = ANY($1::text[]) ORDER BY i.id`, [showcaseNftIds])).rows; }
function check(item: Row) {
  const definition = showcaseItems.find((entry) => entry.id === item.id)!;
  const seedCreator = showcaseCreators[definition.creator].id;
  const transferred = (journal.ownerUserId && item.creatorId === journal.ownerUserId) || (item.paymentHash && item.paymentHash === journal.items[item.id]?.feeHash?.toLowerCase() && item.paymentPayer === journal.owner?.toLowerCase());
  if (!showcaseNftIds.includes(item.id) || item.hasSubmission || item.hasPlan || (!transferred && (item.creatorId !== seedCreator || item.creatorWallet || item.creatorPrivy || item.creatorEmail))) throw new Error("A sample belongs to a real account or has custom mint settings. Review it before activation.");
  if (item.contractAddress && item.contractAddress.toLowerCase() !== journal.items[item.id]?.address?.toLowerCase() && !journal.items[item.id]?.deploymentHash) throw new Error("An existing collection will not be replaced.");
  showcaseCollectionPlan(item, origin);
}
async function catalog() { const items = await rows(); if (items.length !== showcaseNftIds.length) throw new Error("All eight original showcase NFT entries must exist."); items.forEach(check); return items; }
async function publicState() {
  return { chainId: 5042002, recipient, owner: journal.owner, factory: journal.factory, origin, creationFee: "2", items: (await catalog()).map((item) => ({ id: item.id, title: item.title, kind: item.nftKind, imageUrl: item.imageUrl, price: item.mintPriceUsdc, supply: item.maxSupply, walletLimit: showcaseCollectionPlan(item, origin).maxPerWallet, address: item.contractAddress })) };
}
async function backup() { if (backedUp) return; writeFileSync(`/tmp/artic-showcase-before-${Date.now()}.json`, JSON.stringify(await rows(), null, 2), { mode: 0o600 }); backedUp = true; }
async function ownerUser(client: PoolClient) {
  if (journal.ownerUserId) return journal.ownerUserId;
  const wallet = journal.owner!.toLowerCase();
  const verified = (await client.query('SELECT DISTINCT u.id FROM "User" u JOIN "PrivySession" s ON s."userId"=u.id AND s."privyDid"=u."privyId" WHERE s."expiresAt">NOW() AND s."walletAddresses"::jsonb @> $1::jsonb', [JSON.stringify([wallet])])).rows;
  if (verified.length > 1) throw new Error("This wallet is linked to more than one active account. Resolve the account before assigning the samples.");
  const existing = verified[0] || (await client.query('SELECT id FROM "User" WHERE LOWER("walletAddress")=$1', [wallet])).rows[0];
  const id = existing?.id || `showcase-owner-${randomUUID()}`;
  if (!existing) await client.query('INSERT INTO "User" (id,"walletAddress",username,"isCreator","createdAt","updatedAt") VALUES ($1,$2,$3,true,NOW(),NOW())', [id, wallet, "Artic Showcase"]);
  else await client.query('UPDATE "User" SET "isCreator"=true,"updatedAt"=NOW() WHERE id=$1', [id]);
  return id as string;
}
async function recordPayment(item: Row, hash: Hash) {
  await verifiedShowcaseTransaction(rpc, hash, showcaseFeeTransaction(journal.owner!, recipient, item.id));
  const client = await pool.connect(); let ownerId: string | undefined;
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query('SELECT id FROM "Item" WHERE id=$1 FOR UPDATE', [item.id]);
    const current = (await rows(client)).find((row) => row.id === item.id)!; check(current);
    if (current.contractAddress) throw new Error("This collection is already deployed; no new fee will be recorded.");
    ownerId = await ownerUser(client);
    if (current.paymentHash && (current.paymentHash !== hash.toLowerCase() || current.paymentOwner !== ownerId)) throw new Error("A different creation payment is already assigned.");
    const plan = showcaseCollectionPlan(current, origin);
    if (!current.paymentHash) await client.query('INSERT INTO "CollectionCreationPayment" ("itemId","ownerUserId","txHash","payerWallet","recipientWallet","chainId",amount,"paidAt") VALUES ($1,$2,$3,$4,$5,5042002,$6,NOW())', [item.id, ownerId, hash.toLowerCase(), journal.owner!.toLowerCase(), recipient.toLowerCase(), COLLECTION_CREATION_FEE.toString()]);
    await client.query('UPDATE "Item" SET "creatorId"=$1,"maxPerWallet"=$2,"updatedAt"=NOW() WHERE id=$3', [ownerId, plan.maxPerWallet, item.id]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  journal.ownerUserId = ownerId; save();
}
function stable(item: Row) { return JSON.stringify([item.id, item.title, item.symbol, item.nftKind, item.imageCount, item.maxSupply, item.maxPerWallet, item.mintPriceUsdc, item.royaltyBps, item.metadataUri, item.mintStartTime, item.creatorId]); }
async function recordCollection(item: Row, hash: Hash) {
  const verified = await verifyShowcaseCollection(rpc, hash, journal.owner!, journal.factory!, item, origin);
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query('SELECT id FROM "Item" WHERE id=$1 FOR UPDATE', [item.id]);
    const current = (await rows(client)).find((row) => row.id === item.id)!; check(current);
    if (stable(current) !== stable(item) || current.creatorId !== journal.ownerUserId || current.paymentHash !== journal.items[item.id].feeHash?.toLowerCase() || current.paymentAmount !== COLLECTION_CREATION_FEE.toString() || current.paymentPayer !== journal.owner!.toLowerCase()) throw new Error("The collection settings or creation payment changed. Its receipt is saved for recovery.");
    if ((await client.query('SELECT id FROM "Item" WHERE LOWER("contractAddress")=$1 AND id<>$2', [verified.address.toLowerCase(), item.id])).rowCount) throw new Error("The contract is already linked to another collection.");
    await client.query('UPDATE "Item" SET "contractAddress"=$1,"deploymentFactory"=$2,status=$3,"mintedCount"=$4,"maxPerWallet"=$5,description=$6,"updatedAt"=NOW() WHERE id=$7 AND "contractAddress" IS NULL', [verified.address, journal.factory, verified.minted >= item.maxSupply! ? "MINTED_OUT" : "LIVE", verified.minted, verified.maxPerWallet, liveShowcaseDescription(item), item.id]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  journal.items[item.id].address = verified.address; save();
  console.log(`Live on Arc Testnet: ${item.title}, ${verified.address}`);
}
async function metadata(item: Row) {
  const plan = showcaseCollectionPlan(item, origin);
  for (const path of item.imageCount > 1 ? Array.from({ length: item.imageCount }, (_, index) => `${plan.uri}${index + 1}`) : [plan.uri]) {
    const response = await fetch(path, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
    if (!response.ok) throw new Error(`Public metadata is unavailable for ${item.title}.`);
    const body = await response.json(); if (!body.image || typeof body.image !== "string") throw new Error("The collection metadata is missing its image.");
  }
}
function sign(key: string, label: string, transaction: ActivationTransaction) { active = { key, label, transaction }; return { kind: "sign", ...active }; }
function progress(key: string): Hash | undefined { if (key === "factory") return journal.factoryHash; const [stage, id] = key.split(":"); return stage === "fee" ? journal.items[id]?.feeHash : journal.items[id]?.deploymentHash; }
async function next() {
  if (!journal.owner) throw new Error("Connect the wallet that will own the collections.");
  if (await rpc.getChainId() !== 5042002) throw new Error("The RPC must be on Arc Testnet.");
  if (journal.requested && !progress(journal.requested)) return { kind: "recover", key: journal.requested, label: "A wallet request was started. Enter its transaction hash before continuing." };
  const pending = async (hash: Hash) => { try { const receipt = await rpc.getTransactionReceipt({ hash }); if (receipt.status !== "success") throw new Error("A saved transaction reverted. Its hash is retained; review it before retrying."); return false; } catch (error) { if (error instanceof TransactionReceiptNotFoundError) return true; throw error; } };
  if (!journal.factory) {
    if (!journal.factoryHash) return sign("factory", "Create the NFT factory with mint controls and resale trading", showcaseFactoryTransaction(journal.owner, recipient));
    if (await pending(journal.factoryHash)) return { kind: "pending", hash: journal.factoryHash, label: "Waiting for the NFT factory" };
    journal.factory = await verifyShowcaseFactory(rpc, journal.factoryHash, journal.owner, recipient); save();
  }
  for (const item of await catalog()) {
    const saved = journal.items[item.id] ||= {};
    if (item.contractAddress) {
      if (!saved.deploymentHash) throw new Error("A deployed collection has no saved creation receipt.");
      if (saved.address?.toLowerCase() !== item.contractAddress.toLowerCase()) {
        const recovered = await verifyShowcaseCollection(rpc, saved.deploymentHash, journal.owner, journal.factory, { ...item, contractAddress: null, mintedCount: 0 }, origin);
        if (recovered.address.toLowerCase() !== item.contractAddress.toLowerCase()) throw new Error("The saved receipt identifies a different collection.");
        saved.address = recovered.address; save();
      }
      continue;
    }
    if (!item.paymentHash) {
      if (!saved.feeHash) return sign(`fee:${item.id}`, `Pay 2 test USDC creation fee · ${item.title}`, showcaseFeeTransaction(journal.owner, recipient, item.id));
      if (await pending(saved.feeHash)) return { kind: "pending", hash: saved.feeHash, label: `Waiting for creation payment · ${item.title}` };
      await recordPayment(item, saved.feeHash); return next();
    }
    if (!journal.ownerUserId && saved.feeHash && item.paymentHash === saved.feeHash.toLowerCase() && item.paymentPayer === journal.owner.toLowerCase()) {
      await verifiedShowcaseTransaction(rpc, saved.feeHash, showcaseFeeTransaction(journal.owner, recipient, item.id));
      journal.ownerUserId = item.paymentOwner!; save();
    }
    if (!saved.feeHash || item.paymentHash !== saved.feeHash.toLowerCase() || item.paymentOwner !== journal.ownerUserId) throw new Error("Review the sample's existing creation payment before continuing.");
    if (!saved.deploymentHash) { await metadata(item); return sign(`deploy:${item.id}`, `Create collection · ${item.title}`, showcaseMintTransaction(journal.owner, journal.factory, item, origin)); }
    if (await pending(saved.deploymentHash)) return { kind: "pending", hash: saved.deploymentHash, label: `Waiting for collection · ${item.title}` };
    await recordCollection(item, saved.deploymentHash);
  }
  return { kind: "complete", label: "All eight collections are live and ready for minting.", state: await publicState() };
}
function reply(response: ServerResponse, status: number, value: unknown) { response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); response.end(JSON.stringify(value)); }
async function body(request: IncomingMessage) { let bytes = 0; const chunks: Buffer[] = []; for await (const value of request) { const chunk = Buffer.from(value); bytes += chunk.length; if (bytes > 4096) throw new Error("Request too large."); chunks.push(chunk); } return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
function authorized(request: IncomingMessage) { const value = request.headers["x-artic-activation"]; return typeof value === "string" && value.length === token.length && timingSafeEqual(Buffer.from(value), Buffer.from(token)); }
async function handle(request: IncomingMessage, response: ServerResponse) {
  if (request.headers.host !== `127.0.0.1:${port}`) return reply(response, 403, { error: "Use the local activation address." });
  if (request.method === "GET" && ["/", "/app.js"].includes(request.url || "")) {
    response.writeHead(200, { "Content-Type": request.url === "/app.js" ? "text/javascript" : "text/html", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://articmarketplace.xyz; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", "X-Content-Type-Options": "nosniff" });
    return response.end(readFileSync(new URL(request.url === "/app.js" ? "./showcase-wallet.js" : "./showcase-wallet.html", import.meta.url)));
  }
  if (!authorized(request) || (request.method === "POST" && request.headers.origin !== localOrigin)) return reply(response, 403, { error: "Use the private activation link from this workspace." });
  if (request.method === "GET" && request.url === "/api/state") return reply(response, 200, await publicState());
  if (request.method !== "POST" || working) return reply(response, working ? 409 : 405, { error: "Wait for the current step to finish." });
  working = true;
  try {
    const input = await body(request);
    if (request.url === "/api/connect") {
      if (!isAddress(input.wallet)) throw new Error("Connect a valid wallet.");
      const wallet = getAddress(input.wallet);
      if (journal.owner && journal.owner.toLowerCase() !== wallet.toLowerCase() && (journal.factoryHash || journal.requested || Object.values(journal.items).some((item) => item.feeHash || item.deploymentHash))) throw new Error("Resume with the wallet that started this activation.");
      await backup(); journal.owner = wallet; save(); return reply(response, 200, await publicState());
    }
    if (request.url === "/api/next") return reply(response, 200, await next());
    if (request.url === "/api/request") {
      if (!active || active.key !== input.key || journal.requested) throw new Error("Refresh the activation step before signing.");
      await rpc.estimateGas({ account: active.transaction.from, ...(active.transaction.to ? { to: active.transaction.to } : {}), data: active.transaction.data, value: BigInt(active.transaction.value) });
      journal.requested = active.key; save(); return reply(response, 200, { ok: true });
    }
    if (request.url === "/api/rejected") { if (input.key !== journal.requested) throw new Error("The wallet request changed."); delete journal.requested; save(); return reply(response, 200, { ok: true }); }
    if (request.url === "/api/submitted") {
      if (input.key !== journal.requested || typeof input.hash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(input.hash)) throw new Error("Provide the transaction hash for the saved wallet request.");
      const hash = input.hash.toLowerCase() as Hash;
      if (input.key === "factory") journal.factoryHash = hash;
      else { const [stage, id] = String(input.key).split(":"); if (!["fee", "deploy"].includes(stage) || !showcaseNftIds.includes(id)) throw new Error("Invalid collection step."); const item = journal.items[id] ||= {}; if (stage === "fee") item.feeHash = hash; else item.deploymentHash = hash; }
      delete journal.requested; active = undefined; save(); return reply(response, 200, { ok: true });
    }
    reply(response, 404, { error: "Not found." });
  } finally { working = false; }
}
async function main() {
  if (await rpc.getChainId() !== 5042002) throw new Error("Use Arc Testnet only.");
  const items = await catalog();
  console.log(JSON.stringify({ mode: process.argv.includes("--serve") ? "wallet" : "preview", collections: items.map((item) => ({ id: item.id, title: item.title, priceUsdc: item.mintPriceUsdc, supply: item.maxSupply, walletLimit: showcaseCollectionPlan(item, origin).maxPerWallet, deployed: !!item.contractAddress })), creationFeesUsdc: items.filter((item) => !item.paymentHash).length * 2, walletSignatureRequired: true }, null, 2));
  if (!process.argv.includes("--serve")) return pool.end();
  await Promise.all(items.filter((item) => !item.contractAddress).map(metadata));
  if (journal.factoryHash && journal.factory && journal.owner) await verifyShowcaseFactory(rpc, journal.factoryHash, journal.owner, recipient);
  const server = createServer((request, response) => { void handle(request, response).catch((error: unknown) => reply(response, 400, { error: error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, "[database]") : "Activation could not continue. Saved transaction hashes are retained." })); });
  server.requestTimeout = 30_000; server.headersTimeout = 10_000;
  server.listen(port, "127.0.0.1", () => console.log(`Wallet activation: ${localOrigin}/#${token}`));
  server.on("error", () => { console.error("The local activation port is unavailable."); void pool.end(); process.exitCode = 1; });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { server.close(); void pool.end().then(() => process.exit(0)); });
}
main().catch(() => { console.error("Showcase activation could not start. Check the configured catalog and Arc Testnet connection; no wallet transactions were sent."); void pool.end(); process.exitCode = 1; });
