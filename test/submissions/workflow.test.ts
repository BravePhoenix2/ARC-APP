import assert from "node:assert/strict";
import { test, before, after, afterEach } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

const directory = mkdtempSync(join(tmpdir(), "artiq-submissions-"));
process.env.DATABASE_URL = `file:${join(directory, "test.db")}`;
process.env.ARTIQ_AI_PIXEL_SCREENING = "false";
const owner = "0x1111111111111111111111111111111111111111";
const reviewer = "0x2222222222222222222222222222222222222222";
const reviewerEmail = "reviewer@example.com";
const other = "0x3333333333333333333333333333333333333333";
process.env.ARTIQ_ADMIN_WALLETS = reviewer;
process.env.ARTIQ_ADMIN_EMAILS = reviewerEmail;
delete process.env.NEXT_PUBLIC_PRIVY_APP_ID;
delete process.env.PRIVY_APP_ID;
const origin = "http://localhost:3000";
let db: (typeof import("../../lib/prisma"))["prisma"];
let submissions: typeof import("../../app/api/submissions/route");
let review: typeof import("../../app/api/admin/submissions/[id]/route");
let catalog: typeof import("../../app/api/items/route");
let uploads: typeof import("../../app/api/uploads/route");
let imageRoute: typeof import("../../app/api/uploads/[id]/route");
let adminQueue: typeof import("../../app/api/admin/submissions/route");
let itemStatus: typeof import("../../app/api/items/[id]/status/route");
let ownerCookie: string;
let reviewerCookie: string;
let reviewerId: string;
let otherCookie: string;
const originalFetch = globalThis.fetch;

async function cookie(walletAddress: string) {
  const token = randomBytes(32).toString("hex");
  await db.walletSession.create({ data: { walletAddress, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 10 * 60_000) } });
  return `artiq_wallet_session=${token}`;
}
async function emailReviewerCookie() {
  const user = await db.user.create({ data: { email: reviewerEmail, emailVerifiedAt: new Date() } });
  reviewerId = user.id;
  const token = randomBytes(32).toString("hex");
  await db.emailSession.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 10 * 60_000) } });
  return `artiq_email_session=${token}`;
}
function request(path: string, method = "GET", body?: unknown, session?: string, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, { method, headers: {
    ...(method !== "GET" ? { Origin: requestOrigin, "Content-Type": "application/json" } : {}),
    ...(session ? { Cookie: session, ...(session === reviewerCookie ? { "X-Artiq-Account-ID": reviewerId } : { "X-Wallet-Address": session === ownerCookie ? owner : other }) } : {}),
  }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}
const application = { itemType: "NFT", creationMethod: "AI_GENERATED", creatorName: "Test creator", contactEmail: "creator@example.com", title: "Study No. 1", description: "An AI-generated NFT collection.", imageUrl: "https://example.com/art.png", priceUsdc: "25.5", maxSupply: 100 };

before(async () => {
  writeFileSync(join(directory, "test.db"), "");
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "db", "push"], { env: process.env, stdio: "pipe" });
  ({ prisma: db } = await import("../../lib/prisma"));
  submissions = await import("../../app/api/submissions/route");
  review = await import("../../app/api/admin/submissions/[id]/route");
  catalog = await import("../../app/api/items/route");
  uploads = await import("../../app/api/uploads/route");
  imageRoute = await import("../../app/api/uploads/[id]/route");
  adminQueue = await import("../../app/api/admin/submissions/route");
  itemStatus = await import("../../app/api/items/[id]/status/route");
  ownerCookie = await cookie(owner); reviewerCookie = await emailReviewerCookie(); otherCookie = await cookie(other);
});
after(async () => { await db?.$disconnect(); rmSync(directory, { recursive: true, force: true }); });
afterEach(() => { globalThis.fetch = originalFetch; process.env.ARTIQ_AI_PIXEL_SCREENING = "false"; });

test("a folder series stays private until creation and publishes distinct ordered token images without review", async () => {
  const images = [];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWOwr9jyHwAE0AJrq3udBQAAAABJRU5ErkJggg==", "base64");
  for (let index = 1; index <= 3; index++) {
    const form = new FormData(); form.set("file", new File([png], `${index}.png`, { type: "image/png" })); form.set("itemType", "NFT");
    const uploaded = await uploads.POST(new NextRequest(`${origin}/api/uploads`, { method: "POST", headers: { Origin: origin, Cookie: ownerCookie, "X-Wallet-Address": owner }, body: form }));
    assert.equal(uploaded.status, 201);
    images.push({ imageUrl: (await uploaded.json()).url as string, filename: `${index}.png` });
  }
  const body = { ...application, maxSupply: 3, images, imageUrl: images[0].imageUrl };
  const finalImageId = images[2].imageUrl.split("/").pop()!;
  assert.equal((await imageRoute.GET(request(images[2].imageUrl), { params: Promise.resolve({ id: finalImageId }) })).status, 404);
  assert.equal((await submissions.POST(request("/api/submissions", "POST", body, otherCookie))).status, 400);
  const created = await submissions.POST(request("/api/submissions", "POST", body, ownerCookie));
  assert.equal(created.status, 201); const { submission } = await created.json();
  assert.equal(submission.imageCount, 3);
  assert.equal(submission.status, "APPROVED");
  const itemId = submission.itemId;
  assert.ok(itemId);
  const queue = await adminQueue.GET(request("/api/admin/submissions", "GET", undefined, reviewerCookie));
  const queued = (await queue.json()).submissions.find((entry: { id: string }) => entry.id === submission.id);
  assert.equal(queued, undefined, "new NFT collections never enter the pending review queue");
  const publishedImages = await db.collectionImage.findMany({ where: { itemId }, orderBy: { position: "asc" } });
  assert.deepEqual(publishedImages.map((image) => image.filename), ["1.png", "2.png", "3.png"]);
  const published = await imageRoute.GET(request(images[2].imageUrl), { params: Promise.resolve({ id: finalImageId }) });
  assert.equal(published.status, 200); assert.match(published.headers.get("cache-control")!, /public/);
  const { itemMetadataUri } = await import("../../lib/itemMetadata");
  assert.match(itemMetadataUri(await db.item.findUniqueOrThrow({ where: { id: itemId } })), /\/metadata\/$/);
  const tokenMetadata = await import("../../app/api/items/[id]/metadata/[tokenId]/route");
  for (let index = 1; index <= 3; index++) {
    const metadata = await tokenMetadata.GET(request(`/api/items/${itemId}/metadata/${index}`), { params: Promise.resolve({ id: itemId, tokenId: String(index) }) });
    assert.equal(metadata.status, 200); const json = await metadata.json();
    assert.equal(new URL(json.image).pathname, images[index - 1].imageUrl); assert.equal(json.name, `${application.title} #${index}`);
  }
  for (const tokenId of ["0", "4", "-1", "foo"]) assert.equal((await tokenMetadata.GET(request("/metadata"), { params: Promise.resolve({ id: itemId, tokenId }) })).status, 404);
  // Remove this fixture so later legacy count assertions keep their original scope.
  await db.collectionImage.deleteMany({ where: { OR: [{ itemId }, { submissionId: submission.id }] } });
  await db.submission.delete({ where: { id: submission.id } }); await db.item.delete({ where: { id: itemId } });
});

test("watchlists are private, account-bound and idempotent; creator pages expose published work only", async () => {
  const list = await import("../../app/api/watchlist/route");
  const toggle = await import("../../app/api/watchlist/[id]/route");
  const profile = await import("../../app/api/creators/[id]/route");
  const creator = await db.user.findUniqueOrThrow({ where: { walletAddress: owner } });
  await db.user.update({ where: { id: creator.id }, data: { bio: "Public artist biography", email: "private-contact@example.com" } });
  const item = await db.item.create({ data: { creatorId: creator.id, title: "Watchlist fixture", itemType: "NFT", mintPriceUsdc: 5 } });
  const params = { params: Promise.resolve({ id: item.id }) };
  assert.equal((await list.GET(request("/api/watchlist"))).status, 401);
  assert.equal((await toggle.PUT(request("/api/watchlist/x", "PUT"), params)).status, 401);
  assert.equal((await toggle.PUT(request("/api/watchlist/x", "PUT", undefined, ownerCookie, "https://evil.example"), params)).status, 403);
  const mismatch = request("/api/watchlist/x", "PUT", undefined, ownerCookie); mismatch.headers.set("X-Wallet-Address", other);
  assert.equal((await toggle.PUT(mismatch, params)).status, 401);
  assert.equal((await toggle.PUT(request("/api/watchlist/missing", "PUT", undefined, ownerCookie), { params: Promise.resolve({ id: "missing" }) })).status, 404);
  for (let index = 0; index < 2; index++) assert.equal((await toggle.PUT(request("/api/watchlist/x", "PUT", { userId: "spoofed" }, ownerCookie), params)).status, 200);
  assert.equal(await db.watchlistEntry.count({ where: { itemId: item.id } }), 1);
  const saved = await list.GET(request("/api/watchlist", "GET", undefined, ownerCookie));
  assert.equal(saved.headers.get("cache-control"), "private, no-store");
  const body = await saved.json(); assert.deepEqual(body.ids, [item.id]);
  assert.ok(!JSON.stringify(body).includes("private-contact@example.com"));
  assert.deepEqual((await (await list.GET(request(`/api/watchlist?userId=${creator.id}`, "GET", undefined, otherCookie))).json()).ids, []);
  assert.equal((await toggle.PUT(request("/api/watchlist/x", "PUT", undefined, otherCookie), params)).status, 200);
  for (let index = 0; index < 2; index++) assert.equal((await toggle.DELETE(request("/api/watchlist/x", "DELETE", undefined, ownerCookie), params)).status, 200);
  assert.equal(await db.watchlistEntry.count({ where: { itemId: item.id } }), 1, "removal never affects another account");
  const response = await profile.GET(request(`/api/creators/${creator.id}`), { params: Promise.resolve({ id: creator.id }) });
  assert.equal(response.status, 200); const publicCreator = (await response.json()).creator;
  assert.equal(publicCreator.bio, "Public artist biography");
  assert.ok(publicCreator.items.some((entry: { id: string }) => entry.id === item.id));
  assert.equal(publicCreator.email, undefined); assert.equal(publicCreator.submissions, undefined);
  assert.equal(publicCreator.items[0].creator.email, undefined);
  const unpublished = await db.user.create({ data: { email: "not-public@example.com" } });
  assert.equal((await profile.GET(request("/creator"), { params: Promise.resolve({ id: unpublished.id }) })).status, 404);
  // Restore fixtures for the original catalog assertions that follow.
  await db.watchlistEntry.deleteMany({ where: { itemId: item.id } }); await db.item.delete({ where: { id: item.id } });
});

test("submission authentication, AI policy, privacy, approval, rejection, and image workflow", async () => {
  assert.equal((await submissions.POST(request("/api/submissions", "POST", application))).status, 401);
  assert.equal((await submissions.POST(request("/api/submissions", "POST", application, ownerCookie, "https://evil.example"))).status, 403);
  const changedWallet = request("/api/submissions", "POST", application, ownerCookie);
  changedWallet.headers.set("x-wallet-address", other);
  assert.equal((await submissions.POST(changedWallet)).status, 401, "cross-tab session changes cannot misattribute applications");
  assert.equal((await submissions.POST(request("/api/submissions", "POST", { ...application, priceUsdc: "-2" }, ownerCookie))).status, 400);
  assert.equal((await submissions.POST(request("/api/submissions", "POST", { ...application, imageUrl: "javascript:alert(1)" }, ownerCookie))).status, 400);
  assert.equal((await catalog.POST(request("/api/items", "POST"))).status, 405, "legacy creation cannot bypass submission validation");

  const created = await submissions.POST(request("/api/submissions", "POST", { ...application, creatorWalletAddress: other, status: "REJECTED", reviewedBy: `user:${reviewerId}`, reviewedAt: new Date().toISOString(), itemId: "attacker-item" }, ownerCookie));
  assert.equal(created.status, 201);
  const { submission } = await created.json();
  assert.equal(submission.status, "APPROVED");
  assert.equal(submission.reviewedBy, null, "automatic NFT publication does not impersonate a reviewer");
  assert.equal(submission.reviewedAt, null);
  assert.notEqual(submission.itemId, "attacker-item");
  assert.equal(submission.creationMethod, "AI_GENERATED", "AI-generated NFTs are accepted");
  assert.equal(await db.item.count(), 1, "NFT setup publishes without a reviewer approval");
  const ownerRecord = await db.user.findUniqueOrThrow({ where: { id: submission.creatorId } });
  assert.equal(ownerRecord.walletAddress, owner, "a spoofed creator address is ignored");
  const privateList = await submissions.GET(request("/api/submissions", "GET", undefined, otherCookie));
  assert.deepEqual((await privateList.json()).submissions, [], "other wallets cannot view an application");
  assert.equal((await adminQueue.GET(request("/api/admin/submissions", "GET", undefined, ownerCookie))).status, 403);
  assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", { decision: "APPROVED" }, ownerCookie), { params: Promise.resolve({ id: submission.id }) })).status, 403);

  assert.ok(submission.itemId);
  const publicCatalog = await catalog.GET(request("/api/items?itemType=NFT"));
  const items = (await publicCatalog.json()).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, application.title);
  assert.equal(items[0].creationMethod, "AI_GENERATED", "NFT publication preserves the declared creation method");
  assert.equal(items[0].status, "UPCOMING", "catalog setup does not claim an undeployed NFT is minting");
  assert.equal(items[0].contactEmail, undefined, "private contact information is not published");
  assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", { decision: "APPROVED" }, reviewerCookie), { params: Promise.resolve({ id: submission.id }) })).status, 409);
  assert.equal(await db.item.count(), 1, "repeat approvals cannot create duplicate items");

  const form = new FormData();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWOwr9jyHwAE0AJrq3udBQAAAABJRU5ErkJggg==", "base64");
  form.set("file", new File([png], "art.png", { type: "image/png" }));
  const imageRequest = new NextRequest(`${origin}/api/uploads`, { method: "POST", headers: { Origin: origin, Cookie: ownerCookie, "X-Wallet-Address": owner }, body: form });
  const uploaded = await uploads.POST(imageRequest);
  assert.equal(uploaded.status, 201);
  const uploadResult = await uploaded.json();
  const imageUrl = uploadResult.url;
  assert.equal(uploadResult.screening.status, "REVIEW_REQUIRED", "an image without AI metadata still requires human review");
  assert.notEqual(uploadResult.screening.provider?.status, "COMPLETED", "metadata screening does not claim pixel analysis");
  assert.equal(uploadResult.screening.provider?.score, undefined, "metadata screening never fabricates a pixel score");
  assert.equal((await imageRoute.GET(request(imageUrl), { params: Promise.resolve({ id: imageUrl.split("/").pop() }) })).status, 404, "pending uploads are private");
  const image = await imageRoute.GET(request(imageUrl, "GET", undefined, ownerCookie), { params: Promise.resolve({ id: imageUrl.split("/").pop() }) });
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await submissions.POST(request("/api/submissions", "POST", { ...application, imageUrl }, otherCookie))).status, 400, "wallets cannot claim someone else's upload");

  const artApplication = {
    ...application,
    itemType: "WEB2_ART",
    creationMethod: "HUMAN",
    humanMadeDeclaration: true,
    creationProcess: "I painted this study by hand using acrylic paint on cotton canvas, with pencil sketches and progress photos documenting each stage.",
    description: "A handmade study in color and texture.",
    category: "PAINTING",
    title: "Physical painting",
    imageUrl,
  };
  for (const [label, body] of [
    ["missing human-made declaration", { ...artApplication, humanMadeDeclaration: undefined }],
    ["AI-generated ART BAZZAR", { ...artApplication, creationMethod: "AI_GENERATED" }],
    ["AI-assisted ART BAZZAR", { ...artApplication, creationMethod: "AI_ASSISTED" }],
    ["insufficient creation process", { ...artApplication, creationProcess: "Painted by hand." }],
    ["external Art image URL", { ...artApplication, imageUrl: "https://example.com/art.png" }],
  ] as const) {
    const response = await submissions.POST(request("/api/submissions", "POST", body, ownerCookie));
    assert.equal(response.status, 400, label);
  }
  assert.equal(await db.submission.count(), 1, "invalid Art applications do not create review-queue entries");

  const spoofedScreening = { version: 1, status: "VERIFIED_HUMAN", signals: [], summary: "Client claims verified human", provider: { name: "sightengine", status: "COMPLETED", score: 0.99 } };
  const art = await submissions.POST(request("/api/submissions", "POST", { ...artApplication, screening: spoofedScreening }, ownerCookie));
  assert.equal(art.status, 201);
  const submittedArt = (await art.json()).submission;
  const artId = submittedArt.id;
  assert.equal(submittedArt.creationMethod, "HUMAN");
  assert.equal(submittedArt.humanMadeDeclaration, true);
  assert.equal(submittedArt.creationProcess, artApplication.creationProcess);
  assert.equal(submittedArt.screening.status, "REVIEW_REQUIRED", "client screening claims are replaced with a server report");
  assert.equal(submittedArt.screening.provider.status, "NOT_CONFIGURED");
  assert.equal(submittedArt.screening.provider.score, undefined, "a spoofed pixel score is never persisted");
  assert.notEqual(submittedArt.screening.summary, spoofedScreening.summary);
  assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", { decision: "REJECTED" }, reviewerCookie), { params: Promise.resolve({ id: artId }) })).status, 400);
  assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", { decision: "REJECTED", reviewNote: "Please send a clearer photo." }, reviewerCookie), { params: Promise.resolve({ id: artId }) })).status, 200);
  assert.equal(await db.item.count(), 1, "rejection never publishes an item");

  const legacyArt = await db.submission.create({ data: {
    creatorId: ownerRecord.id, itemType: "WEB2_ART", creatorName: "Legacy creator", title: "Legacy unverified Art",
    description: "Submitted before authorship evidence was required.", imageUrl: "https://example.com/legacy.png", priceUsdc: 5, category: "PAINTING",
  } });
  assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", {
    decision: "APPROVED", artReviewConfirmed: true, reviewNote: "I reviewed the supplied creation details.",
  }, reviewerCookie), { params: Promise.resolve({ id: legacyArt.id }) })).status, 409, "legacy unverified Art cannot bypass evidence requirements");
  const unchangedLegacy = await db.submission.findUniqueOrThrow({ where: { id: legacyArt.id } });
  assert.equal(unchangedLegacy.status, "PENDING");
  assert.equal(unchangedLegacy.itemId, null);
  assert.equal(unchangedLegacy.reviewedAt, null);

  const physicalArt = await submissions.POST(request("/api/submissions", "POST", { ...artApplication, category: "RUG", title: "Woven study" }, ownerCookie));
  assert.equal(physicalArt.status, 201);
  const physicalId = (await physicalArt.json()).submission.id;
  const approvalNote = "Reviewed the hand-making process and supporting authorship details.";
  for (const [label, body] of [
    ["missing confirmation and note", { decision: "APPROVED" }],
    ["confirmation without a note", { decision: "APPROVED", artReviewConfirmed: true }],
    ["note without confirmation", { decision: "APPROVED", reviewNote: approvalNote }],
    ["short approval note", { decision: "APPROVED", artReviewConfirmed: true, reviewNote: "Too short." }],
  ] as const) {
    assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", body, reviewerCookie), { params: Promise.resolve({ id: physicalId }) })).status, 400, label);
  }
  const unchangedArt = await db.submission.findUniqueOrThrow({ where: { id: physicalId } });
  assert.equal(unchangedArt.status, "PENDING", "failed reviews roll back without changing status");
  assert.equal(unchangedArt.reviewedAt, null);
  assert.equal(unchangedArt.itemId, null);
  assert.equal(await db.item.count(), 1, "no item is published before an Art review is complete");
  const artApproval = { decision: "APPROVED", artReviewConfirmed: true, reviewNote: approvalNote };
  const approvedArt = await review.PATCH(request("/api/admin/submissions/x", "PATCH", artApproval, reviewerCookie), { params: Promise.resolve({ id: physicalId }) });
  assert.equal(approvedArt.status, 200);
  assert.equal((await approvedArt.json()).submission.artReviewConfirmed, true);
  const physicalCatalog = await catalog.GET(request("/api/items?itemType=WEB2_ART"));
  const physicalItems = (await physicalCatalog.json()).items;
  assert.equal(physicalItems.length, 1);
  assert.equal(physicalItems[0].category, "RUG");
  assert.equal(physicalItems[0].priceUsdc, 25.5);
  assert.equal(physicalItems[0].creationMethod, "HUMAN");
  assert.equal(physicalItems[0].contactEmail, undefined);
  assert.equal(physicalItems[0].creationProcess, undefined, "private creation evidence is not published");
  assert.equal((await imageRoute.GET(request(imageUrl), { params: Promise.resolve({ id: imageUrl.split("/").pop() }) })).status, 200, "approved artwork images become public");
  assert.equal((await review.PATCH(request("/api/admin/submissions/x", "PATCH", artApproval, reviewerCookie), { params: Promise.resolve({ id: physicalId }) })).status, 409);
  assert.equal(await db.item.count(), 2, "repeat Art approvals cannot duplicate publication");
});

test("NFT types publish directly, filter publicly, and block soulbound resale", async () => {
  const published = new Map<string, string>();
  for (const nftKind of ["COLLECTIBLE", "EDITION", "SOULBOUND", "MEMBERSHIP"] as const) {
    const settings = {
      ...application, title: `${nftKind} study`, nftKind, priceUsdc: "0", symbol: "STUDY", maxPerWallet: 2,
      royaltyBps: nftKind === "SOULBOUND" ? 0 : 500, metadataUri: "ipfs://bafyexample/metadata.json",
      attributes: [{ trait_type: "Palette", value: "Blue" }, { trait_type: "Year", value: 2026 }],
    };
    const created = await submissions.POST(request("/api/submissions", "POST", settings, ownerCookie));
    assert.equal(created.status, 201);
    const { submission } = await created.json();
    assert.equal(submission.nftKind, nftKind);
    const immediateCatalog = await catalog.GET(request(`/api/items?itemType=NFT&nftKind=${nftKind}`));
    assert.ok((await immediateCatalog.json()).items.some((item: { title: string }) => item.title === settings.title));
    assert.equal(submission.status, "APPROVED");
    const itemId = submission.itemId;
    published.set(nftKind, itemId);
    const response = await catalog.GET(request(`/api/items?itemType=NFT&nftKind=${nftKind}`));
    assert.equal(response.status, 200);
    const publicItem = (await response.json()).items.find((item: { id: string }) => item.id === itemId);
    assert.ok(publicItem);
    for (const key of ["nftKind", "symbol", "maxPerWallet", "royaltyBps", "metadataUri", "attributes"] as const) assert.deepEqual(publicItem[key], settings[key]);
    assert.equal(publicItem.mintPriceUsdc, 0);
    assert.equal(publicItem.status, "UPCOMING", "direct publication does not simulate paid contract deployment");
  }
  assert.equal((await catalog.GET(request("/api/items?nftKind=UNKNOWN"))).status, 400);
  assert.equal((await catalog.GET(request("/api/items?itemType=WEB2_ART&nftKind=SOULBOUND"))).status, 400);
  assert.equal((await catalog.GET(request("/api/items?status=INVALID"))).status, 400);
  const soulboundId = published.get("SOULBOUND")!;
  const soulboundResale = await itemStatus.PATCH(request(`/api/items/${soulboundId}/status`, "PATCH", { status: "LISTED" }, ownerCookie), { params: Promise.resolve({ id: soulboundId }) });
  assert.equal(soulboundResale.status, 400);
  assert.match((await soulboundResale.json()).error, /non-transferable/);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: soulboundId } })).status, "UPCOMING");
  const editionId = published.get("EDITION")!;
  assert.equal((await itemStatus.PATCH(request(`/api/items/${editionId}/status`, "PATCH", { status: "LISTED" }, ownerCookie), { params: Promise.resolve({ id: editionId }) })).status, 200);
});

test("catalog pages stay bounded with tied timestamps, deletions, and newer inserts", async () => {
  const creator = await db.user.create({ data: { username: "Pagination fixture" } });
  const createdAt = new Date("2020-01-01T00:00:00.000Z");
  const wallet = "0x5555555555555555555555555555555555555555";
  await db.user.update({ where: { id: creator.id }, data: { walletAddress: wallet } });
  for (const id of ["page-a", "page-b", "page-c", "page-d", "page-e"]) {
    await db.item.create({ data: { id, creatorId: creator.id, itemType: "NFT", title: id, createdAt } });
  }
  const path = `/api/items?creator=${wallet}&limit=2`;
  const first = await (await catalog.GET(request(path))).json();
  assert.deepEqual(first.items.map((item: { id: string }) => item.id), ["page-e", "page-d"]);
  await db.item.delete({ where: { id: "page-d" } });
  await db.item.create({ data: { id: "page-new", creatorId: creator.id, itemType: "NFT", title: "Newer" } });
  const second = await (await catalog.GET(request(`${path}&cursor=${first.nextCursor}`))).json();
  assert.deepEqual(second.items.map((item: { id: string }) => item.id), ["page-c", "page-b"]);
  const third = await (await catalog.GET(request(`${path}&cursor=${second.nextCursor}`))).json();
  assert.deepEqual(third.items.map((item: { id: string }) => item.id), ["page-a"]);
  assert.equal(third.nextCursor, null);
  for (const query of ["limit=0", "limit=101", "cursor=invalid"]) {
    assert.equal((await catalog.GET(request(`/api/items?${query}`))).status, 400);
  }
});

test("landing trending drops select four published NFTs and advance at the next hour", async () => {
  const { GET } = await import("../../app/api/trending/route");
  const originalNow = Date.now;
  const creator = await db.user.create({ data: { username: "Hourly trending fixture" } });
  try {
    Date.now = () => Date.parse("2030-01-01T12:30:00.000Z");
    for (let index = 0; index < 5; index++) {
      await db.item.create({ data: { id: `trending-${index}`, title: `Published ${index}`, itemType: "NFT", creatorId: creator.id, createdAt: new Date(`2030-01-01T11:5${index}:00.000Z`) } });
    }
    await db.item.create({ data: { id: "trending-next", title: "Published this hour", itemType: "NFT", creatorId: creator.id, createdAt: new Date("2030-01-01T12:10:00.000Z") } });
    await db.item.create({ data: { id: "trending-art", title: "Physical art", itemType: "WEB2_ART", creatorId: creator.id, createdAt: new Date("2030-01-01T11:59:00.000Z") } });
    const response = await GET(request("/api/trending"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=0, s-maxage=1800");
    const first = await response.json();
    assert.deepEqual(first.items.map((item: { id: string }) => item.id), ["trending-4", "trending-3", "trending-2", "trending-1"]);
    assert.equal(first.nextAt, "2030-01-01T13:00:00.000Z");
    assert.deepEqual(Object.keys(first.items[0]).sort(), ["creationMethod", "id", "imageUrl", "status", "title"]);
    Date.now = () => Date.parse("2030-01-01T12:59:59.000Z");
    assert.deepEqual((await (await GET(request("/api/trending"))).json()).items, first.items);
    Date.now = () => Date.parse("2030-01-01T13:00:00.000Z");
    const next = await (await GET(request("/api/trending"))).json();
    assert.deepEqual(next.items.map((item: { id: string }) => item.id), ["trending-next", "trending-4", "trending-3", "trending-2"]);
    assert.equal(next.nextAt, "2030-01-01T14:00:00.000Z");
    await db.item.deleteMany({ where: { creatorId: creator.id } });
    Date.now = () => Date.parse("2000-01-01T00:00:00.000Z");
    assert.deepEqual((await (await GET(request("/api/trending"))).json()).items, []);
  } finally {
    Date.now = originalNow;
    await db.item.deleteMany({ where: { creatorId: creator.id } });
    await db.user.delete({ where: { id: creator.id } });
  }
});

test("a full art review queue does not block direct NFT setup or alter older pending NFTs", async () => {
  const creator = await db.user.findUniqueOrThrow({ where: { walletAddress: owner } });
  const pendingArtBefore = await db.submission.count({ where: { creatorId: creator.id, itemType: "WEB2_ART", status: "PENDING" } });
  await db.submission.createMany({ data: Array.from({ length: 20 - pendingArtBefore }, (_, index) => ({
    creatorId: creator.id, creatorName: "Artist", itemType: "WEB2_ART" as const,
    title: `Queued art ${index}`, description: "Artwork awaiting its human review.", imageUrl: application.imageUrl, priceUsdc: 5,
  })) });
  const legacy = await db.submission.create({ data: {
    creatorId: creator.id, creatorName: "Artist", itemType: "NFT", title: "Older pending NFT",
    description: "An application saved before direct NFT publication.", imageUrl: application.imageUrl, priceUsdc: 1, maxSupply: 5,
  } });
  const created = await submissions.POST(request("/api/submissions", "POST", { ...application, title: "Direct NFT despite art queue" }, ownerCookie));
  assert.equal(created.status, 201);
  const saved = (await created.json()).submission;
  assert.equal(saved.status, "APPROVED");
  assert.ok(saved.itemId);
  const unchanged = await db.submission.findUniqueOrThrow({ where: { id: legacy.id } });
  assert.equal(unchanged.status, "PENDING", "existing applications are never bulk-published by a new NFT creation");
  assert.equal(unchanged.itemId, null);
  const art = await submissions.POST(request("/api/submissions", "POST", {
    ...application, itemType: "WEB2_ART", creationMethod: "HUMAN", humanMadeDeclaration: true,
    creationProcess: "Hand-painted from my own sketches with acrylic paint on a stretched cotton canvas.",
    category: "PAINTING", imageUrl: "/api/uploads/abcdefghijklmnopqrstuvwx",
  }, ownerCookie));
  assert.equal(art.status, 429, "the original art review queue cap is still enforced");
});

test("failed NFT publication rolls back its accepted submission and creator changes together", async () => {
  const creator = await db.user.findUniqueOrThrow({ where: { walletAddress: other } });
  const before = { submissions: await db.submission.count(), items: await db.item.count() };
  await db.$executeRawUnsafe(`CREATE TRIGGER test_reject_nft_publication BEFORE INSERT ON Item
    WHEN NEW.title = 'Atomic failure NFT' BEGIN SELECT RAISE(ABORT, 'publication fixture failure'); END`);
  try {
    const result = await submissions.POST(request("/api/submissions", "POST", { ...application, title: "Atomic failure NFT" }, otherCookie));
    assert.equal(result.status, 500);
    assert.equal(await db.submission.count(), before.submissions, "an accepted submission cannot remain without its item");
    assert.equal(await db.item.count(), before.items);
    const unchanged = await db.user.findUniqueOrThrow({ where: { id: creator.id } });
    assert.equal(unchanged.isCreator, creator.isCreator);
    assert.equal(unchanged.username, creator.username);
  } finally {
    await db.$executeRawUnsafe("DROP TRIGGER test_reject_nft_publication");
  }
});

const scanPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWOwr9jyHwAE0AJrq3udBQAAAABJRU5ErkJggg==", "base64");
function pixelModel(scores: number[]) {
  process.env.ARTIQ_AI_PIXEL_SCREENING = "true";
  process.env.SIGHTENGINE_API_USER = "test-api-user";
  process.env.SIGHTENGINE_API_SECRET = "test-api-secret";
  let calls = 0;
  globalThis.fetch = async (url) => {
    assert.equal(url, "https://api.sightengine.com/1.0/check.json");
    const score = scores[Math.min(calls++, scores.length - 1)];
    return Response.json({ status: "success", type: { ai_generated: score } });
  };
  return () => calls;
}
async function scannedUpload(itemType = "NFT") {
  const form = new FormData(); form.set("file", new File([scanPng], "scan.png", { type: "image/png" })); form.set("itemType", itemType);
  const result = await uploads.POST(new NextRequest(`${origin}/api/uploads`, { method: "POST", headers: { Origin: origin, Cookie: otherCookie, "X-Wallet-Address": other }, body: form }));
  assert.equal(result.status, 201);
  return result.json();
}
const scannedArt = (imageUrl: string) => ({ ...application, itemType: "WEB2_ART", creationMethod: "HUMAN", humanMadeDeclaration: true,
  creationProcess: "I painted this artwork by hand using acrylics and my own preliminary sketches.", category: "PAINTING", imageUrl });

test("an AI image is automatically declined from ART BAZZAR and never published or made public", async () => {
  const calls = pixelModel([0.8]);
  const uploaded = await scannedUpload("WEB2_ART");
  const count = await db.item.count();
  const response = await submissions.POST(request("/api/submissions", "POST", { ...scannedArt(uploaded.url), screening: { status: "REVIEW_REQUIRED", signals: [] } }, otherCookie));
  assert.equal(response.status, 201);
  const { submission } = await response.json();
  assert.equal(calls(), 1, "the server reuses its own upload analysis, never the client's clean report");
  assert.equal(submission.status, "REJECTED"); assert.equal(submission.itemId, null);
  assert.equal(submission.reviewedBy, "system:ai-screening");
  assert.match(submission.reviewNote, /Automatically declined.*NFT.*AI badge/);
  assert.equal(await db.item.count(), count);
  assert.equal((await imageRoute.GET(request(uploaded.url), { params: Promise.resolve({ id: uploaded.url.split("/").pop() }) })).status, 404);
  assert.equal((await review.PATCH(request("/review", "PATCH", { decision: "APPROVED", artReviewConfirmed: true, reviewNote: "I reviewed the process and approve publication." }, reviewerCookie), { params: Promise.resolve({ id: submission.id }) })).status, 409);
});

test("a detected AI NFT cannot hide behind a human declaration and keeps its label in public views", async () => {
  const calls = pixelModel([0.98]);
  const uploaded = await scannedUpload();
  const response = await submissions.POST(request("/api/submissions", "POST", { ...application, imageUrl: uploaded.url, creationMethod: "HUMAN" }, otherCookie));
  assert.equal(response.status, 201);
  const { submission } = await response.json();
  assert.equal(calls(), 1); assert.equal(submission.status, "APPROVED");
  assert.equal(submission.creationMethod, "AI_GENERATED");
  const item = await db.item.findUniqueOrThrow({ where: { id: submission.itemId } });
  assert.equal(item.creationMethod, "AI_GENERATED");
  const cards = (await (await catalog.GET(request("/api/items?itemType=NFT&view=cards"))).json()).items;
  assert.equal(cards.find((entry: { id: string }) => entry.id === item.id).creationMethod, "AI_GENERATED");
  const profile = await import("../../app/api/creators/[id]/route");
  const creator = (await (await profile.GET(request("/creator"), { params: Promise.resolve({ id: item.creatorId }) })).json()).creator;
  assert.equal(creator.items.find((entry: { id: string }) => entry.id === item.id).creationMethod, "AI_GENERATED");
  const toggle = await import("../../app/api/watchlist/[id]/route");
  await toggle.PUT(request("/watchlist", "PUT", undefined, otherCookie), { params: Promise.resolve({ id: item.id }) });
  const watchlist = await import("../../app/api/watchlist/route");
  const saved = await (await watchlist.GET(request("/watchlist", "GET", undefined, otherCookie))).json();
  assert.equal(saved.items.find((entry: { id: string }) => entry.id === item.id).creationMethod, "AI_GENERATED");
  await db.item.update({ where: { id: item.id }, data: { createdAt: new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - 1) } });
  const trending = await import("../../app/api/trending/route");
  const drops = await (await trending.GET(request("/trending"))).json();
  assert.equal(drops.items.find((entry: { id: string }) => entry.id === item.id).creationMethod, "AI_GENERATED");
  const discovery = await import("../../app/api/discovery/route");
  const picks = await (await discovery.GET(request("/discovery"))).json();
  assert.ok(picks.items.every((entry: Record<string, unknown>) => "creationMethod" in entry));
  assert.ok(!JSON.stringify(creator).includes("test-api-secret"));
});

test("a non-cover AI image flags the NFT series and completed scans are not repeated", async () => {
  const calls = pixelModel([0.1, 0.99]);
  const first = await scannedUpload(); const second = await scannedUpload();
  const response = await submissions.POST(request("/api/submissions", "POST", { ...application, creationMethod: "HUMAN", maxSupply: 2, imageUrl: first.url,
    images: [{ imageUrl: first.url, filename: "1-human.png" }, { imageUrl: second.url, filename: "2-ai.png" }] }, otherCookie));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).submission.creationMethod, "AI_GENERATED");
  assert.equal(calls(), 2);
});

test("low detector scores still need art review; an outage cannot publish an NFT or approve unchecked art", async () => {
  pixelModel([0.1]);
  const clean = await scannedUpload("WEB2_ART");
  const pending = await (await submissions.POST(request("/submissions", "POST", scannedArt(clean.url), otherCookie))).json();
  assert.equal(pending.submission.status, "PENDING"); assert.equal(pending.submission.itemId, null);
  const approval = { decision: "APPROVED", artReviewConfirmed: true, reviewNote: "Reviewed the original sketches and hand-painted process evidence." };
  assert.equal((await review.PATCH(request("/review", "PATCH", approval, reviewerCookie), { params: Promise.resolve({ id: pending.submission.id }) })).status, 200);
  globalThis.fetch = async () => { throw new Error("provider unavailable"); };
  const unchecked = await scannedUpload();
  const before = await db.item.count();
  const nft = await submissions.POST(request("/submissions", "POST", { ...application, imageUrl: unchecked.url, creationMethod: "HUMAN" }, otherCookie));
  assert.equal(nft.status, 503); assert.equal((await nft.json()).code, "AI_SCREENING_UNAVAILABLE");
  assert.equal(await db.item.count(), before);
  const art = await (await submissions.POST(request("/submissions", "POST", scannedArt(unchecked.url), otherCookie))).json();
  assert.equal(art.submission.status, "PENDING");
  const rejectedApproval = await review.PATCH(request("/review", "PATCH", approval, reviewerCookie), { params: Promise.resolve({ id: art.submission.id }) });
  assert.equal(rejectedApproval.status, 409); assert.match((await rejectedApproval.json()).error, /screening must complete/);
  pixelModel([0.95]);
  const recovered = await submissions.POST(request("/submissions", "POST", { ...application, imageUrl: unchecked.url, creationMethod: "HUMAN" }, otherCookie));
  assert.equal(recovered.status, 201); assert.equal((await recovered.json()).submission.creationMethod, "AI_GENERATED");
});

test("a historical pending art application with AI signals cannot bypass the publication rule", async () => {
  const creator = await db.user.findUniqueOrThrow({ where: { walletAddress: other } });
  const uploaded = await scannedUpload("WEB2_ART");
  const legacy = await db.submission.create({ data: { ...scannedArt(uploaded.url), itemType: "WEB2_ART", creationMethod: "HUMAN", category: "PAINTING", priceUsdc: 5, creatorId: creator.id,
    screening: { version: 1, status: "FLAGGED", signals: [{ code: "DIFFUSION_PARAMETERS", label: "Generation parameters" }], summary: "AI generation metadata", checkedAt: new Date().toISOString() } } });
  const before = await db.item.count();
  const result = await review.PATCH(request("/review", "PATCH", { decision: "APPROVED", artReviewConfirmed: true, reviewNote: "Attempt to approve despite detected generation metadata." }, reviewerCookie), { params: Promise.resolve({ id: legacy.id }) });
  assert.equal(result.status, 409); assert.equal(await db.item.count(), before);
});

test("rescanned AI art leaves public discovery while owners and recorded buyers retain private access", async () => {
  const uploaded = await scannedUpload("WEB2_ART");
  const creator = await db.user.findUniqueOrThrow({ where: { walletAddress: other } });
  const buyer = await db.user.findUniqueOrThrow({ where: { walletAddress: owner } });
  const item = await db.item.create({ data: { creatorId: creator.id, itemType: "WEB2_ART", title: "Rescanned sold art", imageUrl: uploaded.url, creationMethod: "HUMAN", category: "PAINTING", priceUsdc: 5, sold: true } });
  const toggle = await import("../../app/api/watchlist/[id]/route");
  await toggle.PUT(request("/watchlist", "PUT", undefined, ownerCookie), { params: Promise.resolve({ id: item.id }) });
  const delivery = { recipient: "Test buyer", phone: "0000000000", addressLine1: "Fictional address", city: "Test city", country: "Test country" };
  await db.artOrder.create({ data: { itemId: item.id, buyerId: buyer.id, buyerWallet: owner, chainId: 5042002, marketAddress: reviewer, listingId: "123", txHash: `0x${"f".repeat(64)}`, delivery } });
  await db.item.update({ where: { id: item.id }, data: { creationMethod: "AI_GENERATED" } });
  const detail = await import("../../app/api/items/[id]/route");
  const context = { params: Promise.resolve({ id: item.id }) };
  assert.equal((await detail.GET(request("/item"), context)).status, 404);
  for (const session of [ownerCookie, otherCookie, reviewerCookie]) {
    const response = await detail.GET(request("/item", "GET", undefined, session), context);
    assert.equal(response.status, 200); assert.equal((await response.json()).restrictedArt, true);
    const image = await imageRoute.GET(request(uploaded.url, "GET", undefined, session), { params: Promise.resolve({ id: uploaded.url.split("/").pop() }) });
    assert.equal(image.status, 200); assert.equal(image.headers.get("cache-control"), "private, no-store");
  }
  const stranger = "0x4444444444444444444444444444444444444444";
  const strangerCookie = await cookie(stranger);
  const strangerRequest = request("/item", "GET", undefined, strangerCookie); strangerRequest.headers.set("X-Wallet-Address", stranger);
  assert.equal((await detail.GET(strangerRequest, context)).status, 404);
  const imageRequest = request(uploaded.url, "GET", undefined, strangerCookie); imageRequest.headers.set("X-Wallet-Address", stranger);
  assert.equal((await imageRoute.GET(imageRequest, { params: Promise.resolve({ id: uploaded.url.split("/").pop() }) })).status, 404);
  const list = (await (await catalog.GET(request("/api/items?itemType=WEB2_ART"))).json()).items;
  assert.ok(!list.some((entry: { id: string }) => entry.id === item.id));
  const watchlist = await import("../../app/api/watchlist/route");
  const saved = await (await watchlist.GET(request("/watchlist", "GET", undefined, ownerCookie))).json();
  assert.ok(!saved.ids.includes(item.id));
  const listing = await import("../../app/api/items/[id]/art-listing/route");
  assert.equal((await listing.POST(request("/listing", "POST", { txHash: `0x${"e".repeat(64)}` }, otherCookie), context)).status, 409);
  const order = await import("../../app/api/items/[id]/order/route");
  const retained = await (await order.GET(request("/order", "GET", undefined, ownerCookie), context)).json();
  assert.equal(retained.order.itemId, item.id); assert.deepEqual(retained.order.delivery, delivery);
});
