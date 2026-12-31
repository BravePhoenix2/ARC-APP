import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sources = JSON.parse(readFileSync(resolve(root, "prisma/showcase-artworks.json"), "utf8"));
const folder = resolve(root, "public/showcase");
mkdirSync(folder, { recursive: true });
const cacheIndex = process.argv.indexOf("--audit-cache");
const audited = cacheIndex < 0 ? [] : JSON.parse(readFileSync(process.argv[cacheIndex + 1], "utf8"));
const hosts = new Set(["thumb.wikimedia.org", "upload.wikimedia.org", "openaccess-cdn.clevelandart.org"]);
const credits = [];
for (const work of sources.artworks) {
  const source = new URL(work.imageUrl);
  if (!work.publicDomain || source.protocol !== "https:" || !hosts.has(source.hostname) || source.username || source.password || source.port) throw new Error("Only the credited public-domain showcase sources may be cached.");
  const output = resolve(folder, `${work.id}.jpg`);
  const pending = `${output}.download`;
  try {
    if (!existsSync(output)) {
      const cached = audited.find((image) => image.url === work.imageUrl && image.status === "200" && image.contentType === "image/jpeg" && existsSync(image.file));
      if (cached) copyFileSync(cached.file, pending);
      else execFileSync("curl", ["--fail", "--silent", "--show-error", "--location", "--connect-timeout", "15", "--max-time", "60", "--retry", "3", "--retry-delay", "20", "--retry-max-time", "240", "--max-filesize", "4194304", "--output", pending, work.imageUrl], { stdio: ["ignore", "ignore", "pipe"] });
      const metadata = await sharp(pending).metadata();
      if (metadata.format !== "jpeg" || !metadata.width || !metadata.height) throw new Error(`Showcase image ${work.id} is not a valid JPEG.`);
      copyFileSync(pending, output);
    }
    const bytes = readFileSync(output);
    const metadata = await sharp(bytes).metadata();
    if (metadata.format !== "jpeg" || bytes.length > 4 * 1024 * 1024) throw new Error(`Invalid cached showcase image ${work.id}.`);
    credits.push({ id: work.id, image: `/showcase/${work.id}.jpg`, title: work.title, artist: work.artist, museum: work.museum, source: work.sourceUrl, imageSource: work.imageUrl, license: work.imageLicense || "Public domain / CC0", sha256: createHash("sha256").update(bytes).digest("hex"), width: metadata.width, height: metadata.height });
    console.log(`Cached showcase ${work.id}: ${bytes.length} bytes, ${metadata.width} × ${metadata.height}`);
  } finally { if (existsSync(pending)) rmSync(pending); }
}
writeFileSync(resolve(folder, "credits.json"), JSON.stringify({ license: "Public domain / CC0", images: credits }, null, 2) + "\n");
console.log(`Verified ${credits.length} original showcase images. No artwork pixels were edited.`);
