export type ImageRepairItem = { id: string; imageUrl: string | null; imageCount: number; contractAddress: string | null; mintedCount: number | null };
export type ImageRepairGallery = { id: string; itemId: string; position: number; filename: string; imageUrl: string };
export type ImageRepairAvatar = { id: string; avatarUrl: string | null };
export type ImageRepairSnapshot = { items: ImageRepairItem[]; galleries: ImageRepairGallery[]; avatars: ImageRepairAvatar[] };
export type ShowcaseImageCopy = { source: string; uploadId: string };
type Change = { id: string; before: string; after: string };

/** Canonical URLs also work on deployed clients that still optimize relative upload URLs. */
export function planCatalogImageRepair(snapshot: ImageRepairSnapshot, copies: ShowcaseImageCopy[], origin: string) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password || base.origin !== origin) throw new Error("Use the configured HTTPS application origin.");
  const sources = new Map(copies.map((copy) => {
    if (!/^[a-z0-9]{20,40}$/.test(copy.uploadId)) throw new Error("Invalid showcase image reference.");
    return [copy.source, `/api/uploads/${copy.uploadId}`];
  }));
  const seedItems = new Set(snapshot.items.filter((item) => item.id.startsWith("seed-") && !item.contractAddress && !item.mintedCount).map((item) => item.id));
  const items: Change[] = [];
  const galleries: Change[] = [];
  const avatars: Change[] = [];
  const covers: Array<{ itemId: string; position: number; filename: string; imageUrl: string }> = [];
  const projected = snapshot.galleries.map((image) => {
    const replacement = seedItems.has(image.itemId) ? sources.get(image.imageUrl) : undefined;
    if (!replacement || replacement === image.imageUrl) return image;
    galleries.push({ id: image.id, before: image.imageUrl, after: replacement });
    return { ...image, imageUrl: replacement };
  });
  for (const item of snapshot.items) {
    if (!item.imageUrl) continue;
    let relative = seedItems.has(item.id) ? sources.get(item.imageUrl) : undefined;
    if (!relative) {
      const url = new URL(item.imageUrl, origin);
      if (url.origin !== origin || url.search || url.hash || !/^\/api\/uploads\/[a-z0-9]{20,40}$/.test(url.pathname)) continue;
      relative = url.pathname;
    }
    const target = new URL(relative, origin).href;
    if (target !== item.imageUrl) items.push({ id: item.id, before: item.imageUrl, after: target });
    // The existing private-upload route authorizes published relative gallery
    // references too. Preserve that authorization when canonicalizing a cover.
    const related = projected.filter((image) => image.itemId === item.id);
    if (!related.some((image) => image.imageUrl === relative)) {
      if (item.imageCount > 1 || related.some((image) => image.position === 1)) throw new Error(`Collection ${item.id} needs a cover-reference review before repair.`);
      covers.push({ itemId: item.id, position: 1, filename: "cover", imageUrl: relative });
    }
  }
  const published = new Set([...projected.map((image) => image.imageUrl), ...covers.map((image) => image.imageUrl)]);
  for (const creator of snapshot.avatars) {
    const relative = creator.id.startsWith("seed-creator-") && creator.avatarUrl ? sources.get(creator.avatarUrl) : undefined;
    if (relative && published.has(relative)) avatars.push({ id: creator.id, before: creator.avatarUrl!, after: new URL(relative, origin).href });
  }
  return { items, galleries, covers, avatars };
}
