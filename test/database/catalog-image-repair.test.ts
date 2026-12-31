import assert from "node:assert/strict";
import { test } from "node:test";
import { planCatalogImageRepair, type ImageRepairSnapshot } from "../../lib/catalogImageRepair";

const origin = "https://articmarketplace.xyz";
const source = "https://images.example/showcase.jpg";
const uploadId = "showcaseimage000000056905";
const relative = `/api/uploads/${uploadId}`;
const copies = [{ source, uploadId }];
function snapshot(): ImageRepairSnapshot {
  return {
    items: [
      { id: "seed-art-sample", imageUrl: source, imageCount: 1, contractAddress: null, mintedCount: 0 },
      { id: "real-collection", imageUrl: "/api/uploads/c123456789012345678901234", imageCount: 2, contractAddress: "0x123", mintedCount: 1 },
    ],
    galleries: [{ id: "real-cover", itemId: "real-collection", imageUrl: "/api/uploads/c123456789012345678901234", position: 1, filename: "original.png" }],
    avatars: [{ id: "seed-creator-sample", avatarUrl: source }, { id: "real-user", avatarUrl: source }],
  };
}

test("image repair preserves originals and creates only the public references needed by existing access controls", () => {
  const before = snapshot();
  const untouched = structuredClone(before);
  const plan = planCatalogImageRepair(before, copies, origin);
  assert.deepEqual(before, untouched);
  assert.equal(plan.items.length, 2);
  assert.equal(plan.items[0].after, `${origin}${relative}`);
  assert.equal(plan.items[1].after, `${origin}${before.items[1].imageUrl}`);
  assert.deepEqual(plan.covers, [{ itemId: "seed-art-sample", position: 1, filename: "cover", imageUrl: relative }]);
  assert.deepEqual(plan.avatars, [{ id: "seed-creator-sample", before: source, after: `${origin}${relative}` }]);
  assert.deepEqual(plan.galleries, []);
  for (const change of plan.items) before.items.find((item) => item.id === change.id)!.imageUrl = change.after;
  before.galleries.push({ id: "new-cover", ...plan.covers[0] });
  before.avatars[0].avatarUrl = plan.avatars[0].after;
  assert.deepEqual(planCatalogImageRepair(before, copies, origin), { items: [], galleries: [], covers: [], avatars: [] });
});

test("showcase series keep their token positions, filenames and relative public gallery references", () => {
  const before = snapshot();
  before.items[0].imageCount = 3;
  before.galleries.push({ id: "sample-cover", itemId: before.items[0].id, position: 1, filename: "painting.jpg", imageUrl: source });
  const plan = planCatalogImageRepair(before, copies, origin);
  assert.deepEqual(plan.galleries, [{ id: "sample-cover", before: source, after: relative }]);
  assert.deepEqual(plan.covers, []);
});

test("repair avoids creator hotlinks, signed URLs and on-chain showcase artwork", () => {
  const before = snapshot();
  before.items[0].contractAddress = "0x123";
  before.items[1].imageUrl = source;
  before.items.push({ ...before.items[1], id: "signed-url", imageUrl: `${origin}/api/uploads/c123456789012345678901234?signature=keep` });
  const plan = planCatalogImageRepair(before, copies, origin);
  assert.deepEqual(plan, { items: [], galleries: [], covers: [], avatars: [] });
});

test("repair stops if a cover would change the image series or overwrite a token position", () => {
  const before = snapshot();
  before.galleries = [];
  assert.throws(() => planCatalogImageRepair(before, copies, origin), /cover-reference review/);
  before.items = [before.items[0]];
  before.galleries = [{ id: "other-cover", itemId: before.items[0].id, position: 1, filename: "original", imageUrl: "https://images.example/other.jpg" }];
  assert.throws(() => planCatalogImageRepair(before, copies, origin), /cover-reference review/);
  assert.throws(() => planCatalogImageRepair(snapshot(), copies, "http://example.com"), /HTTPS/);
});
