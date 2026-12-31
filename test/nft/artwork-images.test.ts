import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import sharp from "sharp";
import ts from "typescript";
import type ArtworkImageComponent from "../../components/ArtworkImage";
import { artworkImageSource } from "../../lib/artworkImages";
import sources from "../../prisma/showcase-artworks.json";
import credits from "../../public/showcase/credits.json";

const require = createRequire(import.meta.url);
const MockImage = (props: Record<string, unknown>) => React.createElement("img", props);
const deps: Record<string, unknown> = {
  "next/image": { default: MockImage, __esModule: true },
  "@/hooks/useImageRetry": require("../../hooks/useImageRetry"),
};
const code = ts.transpileModule(readFileSync(new URL("../../components/ArtworkImage.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
const output = { exports: {} as { default: typeof ArtworkImageComponent } };
new Function("require", "module", "exports", code)((name: string) => deps[name] ?? require(name), output, output.exports);
const ArtworkImage = output.exports.default;

test("every bundled showcase image decodes and matches its credited source checksum", async () => {
  assert.equal(credits.images.length, sources.artworks.length);
  for (const work of sources.artworks) {
    assert.equal(work.publicDomain, true);
    const local = `/showcase/${work.id}.jpg`;
    assert.equal(artworkImageSource(work.imageUrl), local);
    assert.equal(artworkImageSource(work.imageUrl.replace("https://thumb.wikimedia.org/", "https://upload.wikimedia.org/")), local);
    const bytes = readFileSync(new URL(`../../public${local}`, import.meta.url));
    const credit = credits.images.find((entry) => entry.id === work.id)!;
    assert.equal(createHash("sha256").update(bytes).digest("hex"), credit.sha256);
    const image = await sharp(bytes).metadata();
    assert.equal(image.format, "jpeg");
    assert.equal(image.width, credit.width);
    assert.equal(image.height, credit.height);
    await sharp(bytes).stats();
  }
});

test("artwork bypasses the failing optimizer and retries transient uploaded-image errors", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let renderer: ReactTestRenderer | undefined;
  const src = "/api/uploads/c123456789012345678901234";
  try {
    await act(async () => { renderer = create(React.createElement(ArtworkImage, { src, alt: "Uploaded artwork", width: 100, height: 100, unoptimized: false })); });
    assert.equal(renderer!.root.findByType("img").props.src, src);
    assert.equal(renderer!.root.findByType("img").props.unoptimized, true);
    act(() => renderer!.root.findByType("img").props.onError({}));
    assert.match(JSON.stringify(renderer!.toJSON()), /Loading artwork/);
    act(() => t.mock.timers.tick(600));
    assert.match(renderer!.root.findByType("img").props.src, /_artic_retry=1/);
    act(() => renderer!.root.findByType("img").props.onLoad({}));
    assert.equal(renderer!.root.findAllByType("img").length, 1);
  } finally { await act(async () => renderer?.unmount()); }
});

test("creator files and signed external artwork URLs are preserved", () => {
  for (const source of ["/api/uploads/c123456789012345678901234", "https://images.example/original.jpg?signature=keep%2Bthis#art"]) assert.equal(artworkImageSource(source), source);
});
