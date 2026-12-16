import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { middleware } from "../../middleware";
import { contentSecurityPolicy } from "../../lib/contentSecurityPolicy";

test("page middleware replaces forged nonces with a fresh policy for every request", () => {
  const request = new NextRequest("https://articmarketplace.xyz/", { headers: { "x-artic-script-nonce": "attacker", "x-artic-origin-verify": "private-proof", "Content-Security-Policy": "script-src * 'unsafe-inline'" } });
  const first = middleware(request), second = middleware(request);
  const policy = first.headers.get("content-security-policy")!;
  assert.notEqual(policy, second.headers.get("content-security-policy"));
  assert.ok(!policy.includes("attacker")); assert.ok(!policy.includes("unsafe-inline"));
  assert.ok(policy.includes("strict-dynamic")); assert.match(first.headers.get("cache-control")!, /no-store/);
  const nonce = first.headers.get("x-middleware-request-x-artic-script-nonce")!;
  assert.match(nonce, /^[A-Za-z0-9+/]{22}==$/);
  assert.ok(policy.includes(`'nonce-${nonce}'`));
  assert.equal(first.headers.get("x-middleware-request-x-artic-origin-verify"), null);
});
test("production blocks general eval while retaining wallet WASM and development HMR", () => {
  const nonce = "YWJjZGVmZ2hpamtsbW5vcA==";
  const production = contentSecurityPolicy(nonce);
  assert.ok(!production.includes("'unsafe-eval'")); assert.ok(!production.includes("'unsafe-inline'"));
  assert.ok(production.includes("'wasm-unsafe-eval'"));
  assert.ok(contentSecurityPolicy(nonce, true).includes("'unsafe-eval'"));
  assert.throws(() => contentSecurityPolicy("invalid; script-src *"));
});
