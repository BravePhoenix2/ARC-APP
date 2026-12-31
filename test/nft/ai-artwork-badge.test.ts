import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(name: string, dependencies: Record<string, unknown> = {}) {
  const source = readFileSync(new URL(`../../components/${name}.tsx`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const output = { exports: {} as { default: React.ComponentType<Record<string, unknown>> } };
  new Function("require", "module", "exports", code)((id: string) => dependencies[id] ?? require(id), output, output.exports);
  return output.exports.default;
}
const Badge = load("AiArtworkBadge");
const dependencies = {
  "@/components/AiArtworkBadge": { default: Badge, __esModule: true },
  "@/components/WatchlistButton": { default: () => null, __esModule: true },
  "@/components/ArtworkImage": { default: () => null, __esModule: true },
  "next/link": { default: ({ children, href }: React.PropsWithChildren<{ href: string }>) => React.createElement("a", { href }, children), __esModule: true },
};

test("AI badges use the requested text and an accessible explanation, without labelling unflagged artwork", () => {
  for (const creationMethod of ["AI_GENERATED", "AI_ASSISTED"]) {
    const html = renderToStaticMarkup(React.createElement(Badge, { creationMethod }));
    assert.match(html, />AI<\/span>/); assert.match(html, /aria-label="AI-generated or AI-assisted artwork"/);
    assert.match(html, /absolute left-3 top-3/); assert.match(html, /Detection is not proof/);
  }
  for (const creationMethod of ["HUMAN", "UNKNOWN", undefined, null]) assert.equal(renderToStaticMarkup(React.createElement(Badge, { creationMethod })), "");
});

test("watchlist and creator catalog cards retain the AI badge on the image", () => {
  const Card = load("CatalogCard", dependencies);
  const item = { id: "ai-nft", itemType: "NFT", title: "Study", description: null, imageUrl: "/image.png", creationMethod: "AI_GENERATED", mintPriceUsdc: 5, priceUsdc: null, sold: false, creator: { username: "Artist", walletAddress: null } };
  const html = renderToStaticMarkup(React.createElement(Card, { item }));
  assert.match(html, /href="\/nfts\/ai-nft"/); assert.match(html, />AI<\/span>/);
});
