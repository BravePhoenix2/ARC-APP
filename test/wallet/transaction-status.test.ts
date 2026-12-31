import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";
import type TransactionStatusType from "../../components/TransactionStatus";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../../components/TransactionStatus.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const output = { exports: {} as { default: typeof TransactionStatusType } };
new Function("require", "module", "exports", code)((name: string) => name === "@/lib/arcConfig" ? { arcChain: { blockExplorers: { default: { url: "https://testnet.arcscan.app" } } } } : require(name), output, output.exports);
const TransactionStatus = output.exports.default;
const hash = `0x${"a".repeat(64)}` as const;

test("a failed confirmation exposes a status check and never labels an unresolved hash confirmed", async () => {
  let checked: string | undefined;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(React.createElement(TransactionStatus, { pending: false, error: "RPC is busy", hash, unresolved: true, onCheck: async (value) => { checked = value; } })); });
  const button = renderer.root.findByType("button");
  assert.equal(button.children.join(""), "Check transaction status");
  assert.match(renderer.root.findByType("a").children.join(""), /submitted/);
  await act(async () => button.props.onClick());
  assert.equal(checked, hash);
  await act(async () => renderer.unmount());
});

test("the wallet approval stage has an explicit cancel instruction", async () => {
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(React.createElement(TransactionStatus, { pending: true, phase: "wallet", error: "", hash: null })); });
  assert.match(renderer.root.findByProps({ role: "status" }).children.join(""), /cancel in the wallet/);
  assert.equal(renderer.root.findAllByType("button").length, 0);
  await act(async () => renderer.unmount());
});

test("an unknown request requires explicit wallet cancellation before checking whether retry is safe", async () => {
  let cleared = 0;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(React.createElement(TransactionStatus, { pending: false, error: "Unknown request", hash: null, unresolved: true, onCheck: async () => {}, onClearCancelled: async () => { cleared++; } })); });
  const retry = () => renderer.root.findAllByType("button")[1];
  assert.equal(retry().props.disabled, true);
  const checkbox = renderer.root.findByProps({ type: "checkbox" });
  await act(async () => checkbox.props.onChange({ target: { checked: true } }));
  assert.equal(retry().props.disabled, false);
  await act(async () => retry().props.onClick());
  assert.equal(cleared, 1); assert.equal(retry().props.disabled, true);
  await act(async () => renderer.unmount());
});
