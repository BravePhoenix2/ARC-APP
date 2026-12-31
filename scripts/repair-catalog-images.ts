import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { databaseConfiguration } from "../lib/databaseConfig";
import { postgresConnectionConfiguration } from "../lib/databaseTls";
import { canonicalAppOrigin } from "../lib/itemMetadata";
import { prepareUploadedImage } from "../lib/imageUpload";
import { saveUploadBytes } from "../lib/uploadStorage";
import { planCatalogImageRepair, type ImageRepairSnapshot } from "../lib/catalogImageRepair";
import sources from "../prisma/showcase-artworks.json";

const apply = process.argv.includes("--apply");
const config = databaseConfiguration();
if (config.provider !== "postgresql") throw new Error("This repair targets the configured hosted PostgreSQL catalog.");
const origin = canonicalAppOrigin();
const ownerId = "seed-creator-painted-light";
const copies = sources.artworks.map((work) => ({ source: work.imageUrl, uploadId: `showcaseimage${String(work.id).padStart(12, "0")}`, workId: work.id }));
const pool = new Pool({ ...postgresConnectionConfiguration(config.url), max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 15_000, options: `-c search_path=${config.postgresSchema}` });

async function snapshot(client: PoolClient): Promise<ImageRepairSnapshot> {
  // Repairs are limited to IDs confirmed in the public catalog, never private drafts.
  const response = await fetch(`${origin}/api/items?limit=100&imageRepairAudit=${Date.now()}`, { signal: AbortSignal.timeout(30_000), cache: "no-store" });
  if (!response.ok) throw new Error("The live public catalog could not be checked.");
  const body = await response.json() as { items?: Array<{ id: string }>; nextCursor?: string | null };
  if (!Array.isArray(body.items) || body.nextCursor) throw new Error("Review a bounded, complete public catalog before repairing images.");
  const ids = body.items.map((item) => item.id);
  const items = (await client.query('SELECT id,"imageUrl","imageCount","contractAddress","mintedCount","mintPriceUsdc","priceUsdc","maxSupply","maxPerWallet","royaltyBps","metadataUri",status FROM "Item" WHERE id = ANY($1::text[]) ORDER BY id', [ids])).rows;
  const galleries = (await client.query('SELECT id,"itemId",position,filename,"imageUrl" FROM "CollectionImage" WHERE "itemId" = ANY($1::text[]) ORDER BY "itemId",position', [ids])).rows;
  const avatars = (await client.query('SELECT id,"avatarUrl" FROM "User" WHERE id LIKE $1 ORDER BY id', ["seed-creator-%"])).rows;
  return { items, galleries, avatars };
}

async function main() {
  const client = await pool.connect();
  try {
    const before = await snapshot(client);
    const plan = planCatalogImageRepair(before, copies, origin);
    console.log(JSON.stringify({ mode: apply ? "apply" : "preview", covers: plan.items.length, galleryImages: plan.galleries.length, publishedCoverReferences: plan.covers.length, profileImages: plan.avatars.length }));
    const changes = plan.items.length + plan.galleries.length + plan.covers.length + plan.avatars.length;
    if (!changes || !apply) return;
    const backup = `/tmp/artic-image-repair-${Date.now()}.json`;
    writeFileSync(backup, JSON.stringify(before, null, 2));
    console.log(`Original image references saved to ${backup}`);
    const owner = (await client.query('SELECT id,("walletAddress" IS NOT NULL OR "privyId" IS NOT NULL OR "emailVerifiedAt" IS NOT NULL) AS connected FROM "User" WHERE id=$1', [ownerId])).rows[0];
    if (!owner || owner.connected) throw new Error("The reserved showcase owner is unavailable or belongs to a real account.");
    const existing = (await client.query('SELECT id,"ownerUserId",screening FROM "UploadedImage" WHERE id = ANY($1::text[])', [copies.map((copy) => copy.uploadId)])).rows;
    const prepared = [];
    for (const copy of copies) {
      const bytes = readFileSync(`public/showcase/${copy.workId}.jpg`);
      const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
      const stored = existing.find((image) => image.id === copy.uploadId);
      if (stored) {
        if (stored.ownerUserId !== ownerId || stored.screening?.showcaseCache?.sourceSha256 !== sourceSha256) throw new Error("A showcase cache reference is already used by different content.");
        continue;
      }
      const image = await prepareUploadedImage(bytes, "image/jpeg");
      const upload = await saveUploadBytes(image.data, image.mimeType);
      prepared.push({ id: copy.uploadId, ...upload, mimeType: image.mimeType, byteSize: image.data.length, screening: { ...image.screening, showcaseCache: { workId: copy.workId, sourceSha256 } } });
      console.log(`Prepared showcase image ${copy.workId}`);
    }
    await client.query("BEGIN");
    try {
      await client.query('SELECT id FROM "Item" WHERE id = ANY($1::text[]) FOR UPDATE', [before.items.map((item) => item.id)]);
      for (const image of prepared) await client.query('INSERT INTO "UploadedImage" (id,"ownerUserId","mimeType",data,"storageKey","byteSize",screening,"createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,NOW())', [image.id, ownerId, image.mimeType, Buffer.from(image.data), image.storageKey, image.byteSize, JSON.stringify(image.screening)]);
      for (const change of plan.galleries) {
        const result = await client.query('UPDATE "CollectionImage" SET "imageUrl"=$1 WHERE id=$2 AND "imageUrl"=$3', [change.after, change.id, change.before]);
        if (result.rowCount !== 1) throw new Error("A gallery changed during image repair. The transaction was cancelled.");
      }
      for (const cover of plan.covers) await client.query('INSERT INTO "CollectionImage" (id,"itemId",position,filename,"imageUrl") VALUES ($1,$2,$3,$4,$5)', [randomUUID(), cover.itemId, cover.position, cover.filename, cover.imageUrl]);
      for (const change of plan.items) {
        const result = await client.query('UPDATE "Item" SET "imageUrl"=$1 WHERE id=$2 AND "imageUrl"=$3', [change.after, change.id, change.before]);
        if (result.rowCount !== 1) throw new Error("A collection changed during image repair. The transaction was cancelled.");
      }
      for (const change of plan.avatars) {
        const result = await client.query('UPDATE "User" SET "avatarUrl"=$1 WHERE id=$2 AND "avatarUrl"=$3', [change.after, change.id, change.before]);
        if (result.rowCount !== 1) throw new Error("A showcase profile changed during image repair. The transaction was cancelled.");
      }
      const after = (await client.query('SELECT id,"imageUrl","imageCount","contractAddress","mintedCount","mintPriceUsdc","priceUsdc","maxSupply","maxPerWallet","royaltyBps","metadataUri",status FROM "Item" WHERE id = ANY($1::text[]) ORDER BY id', [before.items.map((item) => item.id)])).rows;
      const stable = (items: ImageRepairSnapshot["items"]) => JSON.stringify(items.map(({ imageUrl: _imageUrl, ...item }) => item));
      if (stable(after) !== stable(before.items)) throw new Error("Non-image collection data changed. The repair was cancelled.");
      await client.query("COMMIT");
      console.log("Published image references repaired. Collection settings and uploaded originals were preserved.");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  } finally { client.release(); }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, "[database]") : "Image repair failed."); process.exitCode = 1; }).finally(() => pool.end());
