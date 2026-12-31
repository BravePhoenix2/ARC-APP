import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { seedShowcase, showcaseCreators, showcaseItems } from "../../prisma/seedCatalog";
import { publicItemWhere } from "../../lib/publicCatalog";

const directory = mkdtempSync(join(tmpdir(), "artiq-showcase-seed-"));
process.env.DATABASE_URL = `file:${join(directory, "catalog.db")}`;
let db: typeof import("../../lib/prisma")["prisma"];
let realItem: Awaited<ReturnType<typeof db.item.create>>;
let realCreator: Awaited<ReturnType<typeof db.user.create>>;

before(async () => {
  writeFileSync(join(directory, "catalog.db"), "");
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "db", "push"], { env: process.env, stdio: "pipe" });
  ({ prisma: db } = await import("../../lib/prisma"));
  realCreator = await db.user.create({ data: { username: "Existing creator", walletAddress: "0x1111111111111111111111111111111111111111" } });
  realItem = await db.item.create({ data: { itemType: "NFT", title: "Existing live collection", creatorId: realCreator.id, contractAddress: "0x2222222222222222222222222222222222222222", status: "LIVE", mintedCount: 7 } });
  await db.activity.create({ data: { id: "real-activity", itemId: realItem.id, userId: realCreator.id, type: "MINT" } });
  await db.item.create({ data: { id: "seed-nft-Ascent", itemType: "NFT", title: "Old empty seed", creatorId: realCreator.id, status: "LIVE", mintedCount: 187 } });
});
after(async () => { await db?.$disconnect(); rmSync(directory, { recursive: true, force: true }); });

test("showcase fills the galleries with credited images without altering real accounts, collections, or activity", async () => {
  const result = await seedShowcase(db);
  assert.deepEqual(result, { populated: 20, skipped: 0, artworkListings: 12, nftCollections: 8 });
  assert.deepEqual(await db.item.findUnique({ where: { id: realItem.id } }), realItem);
  assert.deepEqual(await db.user.findUnique({ where: { id: realCreator.id } }), realCreator);
  assert.equal(await db.activity.count(), 1);
  assert.equal(await db.testerProfile.count(), 0);
  const items = await db.item.findMany({ where: { id: { in: showcaseItems.map((item) => item.id) }, AND: [publicItemWhere] }, include: { collectionImages: true, creator: true } });
  assert.equal(items.length, 20);
  for (const item of items) {
    assert.match(item.imageUrl ?? "", /^\/showcase\/\d+\.jpg$/);
    assert.match(item.description ?? "", /Artic showcase/);
    assert.match(item.description ?? "", /Source: https:\/\/(?:www\.)?(?:artic\.edu\/artworks|clevelandart\.org\/art)\//);
    assert.match(item.creator.username ?? "", /Showcase/);
    assert.ok(item.creator.avatarUrl && item.creator.bio);
    assert.equal(item.contractAddress, null);
    assert.equal(item.artListingId, null);
    assert.equal(item.mintedCount, 0);
    assert.equal(item.sold, false);
    if (item.itemType === "NFT") {
      assert.ok(item.maxPerWallet! >= 1 && item.maxPerWallet! <= item.maxSupply!, "wallet limit must fit the collection supply");
      assert.equal(item.status, "UPCOMING");
      assert.equal(item.collectionImages.length, item.imageCount);
    }
  }
  assert.deepEqual(new Set(items.filter((item) => item.itemType === "NFT").map((item) => item.nftKind)), new Set(["COLLECTIBLE", "EDITION", "MEMBERSHIP", "SOULBOUND"]));
});

test("rerunning the seed does not duplicate images or overwrite a connected sample collection", async () => {
  const images = await db.collectionImage.count();
  const bound = await db.item.update({ where: { id: "seed-nft-Ascent" }, data: { title: "Now owned and connected", contractAddress: "0x3333333333333333333333333333333333333333", mintedCount: 1 } });
  const result = await seedShowcase(db);
  assert.equal(result.populated, 19);
  assert.equal(result.skipped, 1);
  assert.equal(await db.item.count(), 21);
  assert.equal(await db.collectionImage.count(), images);
  assert.deepEqual(await db.item.findUnique({ where: { id: bound.id } }), bound);
  assert.equal(await db.activity.count(), 1);
});

test("an authenticated account using a reserved profile ID prevents all seed writes", async () => {
  await db.user.update({ where: { id: showcaseCreators[3].id }, data: { privyId: "did:privy:real-account" } });
  await db.user.update({ where: { id: showcaseCreators[0].id }, data: { bio: "Keep this biography" } });
  await assert.rejects(seedShowcase(db), /linked to a real account/);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: showcaseCreators[0].id } })).bio, "Keep this biography");
});
