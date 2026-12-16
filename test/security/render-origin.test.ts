import assert from "node:assert/strict";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { NextRequest } from "next/server";
import { protectionClientIp, withAbuseProtection } from "../../lib/abuseProtection";
import { createCatalogCronHandler, createMaintenanceCronHandler } from "../../lib/cronJobs";
import { renderIngressFailure, renderOriginConfigurationIssues, verifyRenderOrigin } from "../../lib/originProtection";
import { createRenderServer } from "../../lib/renderServer";
import { testnetConfigurationIssues } from "../../lib/testnetReadiness";

const origin = "https://articmarketplace.xyz";
const secret = "a".repeat(64);
const cronSecret = "b".repeat(64);
const environment = {
  RENDER: "true", ARTIQ_TRUSTED_PROXY: "render-cloudflare", ARTIQ_ORIGIN_VERIFY_SECRET: secret,
  NEXT_PUBLIC_APP_URL: origin, ARTIQ_APP_ORIGIN: origin, CRON_SECRET: cronSecret,
};
const trusted = { host: "articmarketplace.xyz", "x-artic-origin-verify": secret, "x-artic-client-ip": "192.0.2.10" };
const savedEnvironment = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnvironment)) delete process.env[key];
  Object.assign(process.env, savedEnvironment);
});

test("Render trusts only the zone-stamped identity with an exact secret and canonical host", () => {
  assert.deepEqual(verifyRenderOrigin(new Headers(trusted), environment), { allowed: true, clientIp: "192.0.2.10", host: "articmarketplace.xyz" });
  const forwardingHeaders: Record<string, string>[] = [
    { "x-forwarded-for": "203.0.113.1, 203.0.113.2" }, { "cf-connecting-ip": "203.0.113.3" },
    { "true-client-ip": "203.0.113.4" }, { "x-real-ip": "203.0.113.5" }, { "x-vercel-forwarded-for": "203.0.113.6" },
  ];
  for (const extra of forwardingHeaders) assert.equal(verifyRenderOrigin(new Headers({ ...trusted, ...extra }), environment).allowed, true);
  for (const header of ["host", "x-artic-origin-verify", "x-artic-client-ip"]) {
    const headers = new Headers(trusted); headers.delete(header);
    assert.deepEqual(verifyRenderOrigin(headers, environment), { allowed: false, status: 403 });
  }
  for (const host of ["artic.onrender.com", "evil.example", "articmarketplace.xyz.evil.example", "articmarketplace.xyz, evil.example"]) {
    assert.equal(verifyRenderOrigin(new Headers({ ...trusted, host, "x-forwarded-host": trusted.host }), environment).allowed, false);
  }
  for (const supplied of ["", "wrong", "c".repeat(64), `${secret}, ${secret}`, secret.toUpperCase()]) {
    assert.equal(verifyRenderOrigin(new Headers({ ...trusted, "x-artic-origin-verify": supplied }), environment).allowed, false);
  }
});

test("Render rejects missing or malformed custom IPs without using standard forwarding fallbacks", () => {
  for (const ip of ["", "not-an-ip", "192.0.2.10, 192.0.2.11", "fe80::1%eth0", "1".repeat(65)]) {
    assert.equal(verifyRenderOrigin(new Headers({ ...trusted, "x-artic-client-ip": ip, "cf-connecting-ip": "192.0.2.99", "x-forwarded-for": "192.0.2.99" }), environment).allowed, false);
  }
  for (const [ip, expected] of [["2001:0DB8:0:0:0:0:0:1", "2001:db8::1"], ["::FFFF:c000:020a", "192.0.2.10"]]) {
    assert.deepEqual(verifyRenderOrigin(new Headers({ ...trusted, "x-artic-client-ip": ip }), environment), { allowed: true, clientIp: expected, host: trusted.host });
  }
});

test("Render configuration and API protection fail closed, while local development stays usable", async () => {
  for (const extra of [
    { ARTIQ_ORIGIN_VERIFY_SECRET: "" }, { ARTIQ_ORIGIN_VERIFY_SECRET: "short" },
    { ARTIQ_TRUSTED_PROXY: "cloudflare" }, { ARTIQ_TRUSTED_PROXY: "vercel" },
    { NEXT_PUBLIC_APP_URL: "http://localhost:3000" }, { ARTIQ_APP_ORIGIN: "https://other.example" },
    { CRON_SECRET: secret },
  ]) {
    const env = { ...environment, ...extra };
    assert.ok(renderOriginConfigurationIssues(env).length);
    assert.equal(verifyRenderOrigin(new Headers(trusted), env).allowed, false);
  }
  assert.equal(renderIngressFailure(new Headers(), {}), undefined);
  assert.equal(renderIngressFailure(new Headers(), { RENDER: "true" })?.status, 503);
  Object.assign(process.env, environment);
  const spoofed = new NextRequest(origin, { headers: { host: trusted.host, "cf-connecting-ip": "192.0.2.1", "x-forwarded-for": "192.0.2.2" } });
  Object.defineProperty(spoofed, "ip", { value: "192.0.2.3" });
  assert.equal(protectionClientIp(spoofed), null);
  assert.equal(protectionClientIp(new NextRequest(origin, { headers: trusted })), "192.0.2.10");
});

test("spoofed origin requests reach neither the protected handler nor Redis; valid Redis keys ignore forwarding churn", async (t) => {
  Object.assign(process.env, environment, { ARTIQ_SECURITY_REDIS_URL: "https://redis.invalid", ARTIQ_SECURITY_REDIS_TOKEN: "synthetic-redis", ARTIQ_RATE_LIMIT_SECRET: "c".repeat(64) });
  t.mock.method(Date, "now", () => 1_900_000_000_100);
  const keys: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const command = JSON.parse(String(init?.body));
    keys.push(command[3]);
    return Response.json({ result: [1, 60] });
  });
  let called = 0;
  const handler = withAbuseProtection("test.render.origin", "read", async () => { called++; return new Response(null, { status: 204 }); });
  const denied = await handler(new NextRequest(origin, { headers: { host: trusted.host, "cf-connecting-ip": trusted["x-artic-client-ip"], "x-middleware-subrequest": "middleware:middleware" } }));
  assert.equal(denied.status, 403); assert.match(denied.headers.get("cache-control")!, /no-store/);
  assert.equal(called, 0); assert.equal(keys.length, 0); assert.doesNotMatch(await denied.text(), new RegExp(secret));
  for (const forged of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
    assert.equal((await handler(new NextRequest(origin, { headers: { ...trusted, "x-forwarded-for": forged, "cf-connecting-ip": forged } }))).status, 204);
  }
  assert.equal(called, 3); assert.equal(keys.length, 3); assert.equal(new Set(keys).size, 1);
  assert.doesNotMatch(keys.join(""), /192\.0\.2\.10|synthetic-redis/);
});

test("cron bearer credentials alone cannot bypass the edge and failures never load job dependencies", async () => {
  Object.assign(process.env, environment);
  let loaded = 0;
  const handlers = [
    createCatalogCronHandler(async () => { loaded++; throw new Error("unused"); }),
    createMaintenanceCronHandler(async () => { loaded++; throw new Error("unused"); }),
  ];
  for (const handler of handlers) {
    assert.equal((await handler(new Request(origin + "/api/cron/catalog", { headers: { host: trusted.host, authorization: `Bearer ${cronSecret}` } }))).status, 403);
    assert.equal((await handler(new Request(origin + "/api/cron/catalog", { headers: trusted }))).status, 401);
    assert.equal((await handler(new Request(origin + "/api/cron/catalog", { method: "POST", headers: { ...trusted, authorization: `Bearer ${cronSecret}` } }))).status, 405);
  }
  assert.equal(loaded, 0);
});

async function startServer() {
  let hits = 0;
  const server = createRenderServer((request, response) => {
    hits++;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({
      host: request.headers.host, ip: request.headers["x-forwarded-for"], proto: request.headers["x-forwarded-proto"],
      forwardedHost: request.headers["x-forwarded-host"], middleware: request.headers["x-middleware-subrequest"] ?? null,
      forwarded: request.headers.forwarded ?? null, renderIp: request.headers["cf-connecting-ip"] ?? null,
    }));
  }, environment);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { server, port: (server.address() as AddressInfo).port, hits: () => hits };
}
async function close(server: Server) { await new Promise<void>((resolve) => { server.close(() => resolve()); }); }
function rawRequest(port: number, path: string, headers: string[], method = "GET") {
  return new Promise<{ status: number; text: string; headers: Record<string, unknown> }>((resolve, reject) => {
    // Raw header arrays are supported by Node's HTTP client and retain duplicates;
    // the project's Node 22 type definitions only declare the object form.
    const request = httpRequest({ hostname: "127.0.0.1", port, path, method, headers: headers as unknown as import("node:http").OutgoingHttpHeaders, agent: false }, (response) => {
      let text = ""; response.setEncoding("utf8"); response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode!, text, headers: response.headers }));
    });
    request.on("error", reject); request.end();
  });
}

test("the HTTP boundary blocks direct pages, assets, API, cron and health routes, including middleware bypass headers", async () => {
  const app = await startServer();
  try {
    for (const path of ["/", "/nfts", "/_next/static/chunks/app.js", "/brand/hero-artwork.png", "/api/health", "/api/cron/catalog", "/api/cron/maintenance"]) {
      const response = await rawRequest(app.port, path, ["Host", trusted.host, "CF-Connecting-IP", "192.0.2.10", "X-Artic-Client-IP", "192.0.2.10", "X-Forwarded-Host", trusted.host, "X-Middleware-Subrequest", "middleware:middleware:middleware:middleware:middleware", "Authorization", `Bearer ${cronSecret}`]);
      assert.equal(response.status, 403); assert.match(String(response.headers["cache-control"]), /no-store/);
      assert.doesNotMatch(response.text, new RegExp(secret));
    }
    assert.equal(app.hits(), 0);
  } finally { await close(app.server); }
});

test("the HTTP boundary rejects duplicated security headers and replaces forwarded origin metadata", async () => {
  const app = await startServer();
  const headers = Object.entries(trusted).flat();
  try {
    for (const name of Object.keys(trusted)) {
      assert.equal((await rawRequest(app.port, "/", [...headers, name, trusted[name as keyof typeof trusted]])).status, 403);
    }
    assert.equal((await rawRequest(app.port, "/", [...headers.filter((_, i) => i > 1), "Host", "artic.onrender.com"])).status, 403);
    assert.equal(app.hits(), 0);
    const response = await rawRequest(app.port, "/", [...headers, "X-Forwarded-For", "203.0.113.1", "X-Forwarded-Host", "evil.example", "X-Forwarded-Proto", "http", "Forwarded", "for=203.0.113.9;host=evil.example", "CF-Connecting-IP", "203.0.113.8", "X-Middleware-Subrequest", "middleware"]);
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.text), { host: trusted.host, ip: "192.0.2.10", proto: "https", forwardedHost: trusted.host, middleware: null, forwarded: null, renderIp: null });
    assert.equal(app.hits(), 1);
  } finally { await close(app.server); }
});

test("POST, Expect/continue and WebSocket upgrades cannot open an unauthenticated origin path", async () => {
  const app = await startServer();
  try {
    assert.equal((await rawRequest(app.port, "/api/submissions", ["Host", trusted.host], "POST")).status, 403);
    let continued = false;
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest({ hostname: "127.0.0.1", port: app.port, method: "POST", path: "/api/uploads", headers: { Host: trusted.host, Expect: "100-continue", "Content-Length": "1000000" }, agent: false }, (response) => {
        response.resume(); response.on("end", () => { request.end(); resolve(response.statusCode!); });
      });
      request.on("continue", () => { continued = true; request.end(); });
      request.on("error", reject); request.flushHeaders();
    });
    assert.equal(status, 403); assert.equal(continued, false);
    assert.equal((await rawRequest(app.port, "/", [...Object.entries(trusted).flat(), "Connection", "Upgrade", "Upgrade", "websocket"])).status, 403);
    assert.equal(app.hits(), 0);
  } finally { await close(app.server); }
});

test("Render readiness requires secure ingress, Privy, cron and AI; Redis remains optional for one free instance", () => {
  const env = { ...environment, NEXT_PUBLIC_ARC_CHAIN_ID: "5042002", DATABASE_URL: "postgresql://runtime.invalid/db?sslmode=verify-full", DIRECT_URL: "postgresql://migration.invalid/db?sslmode=verify-full", NEXT_PUBLIC_PRIVY_APP_ID: "synthetic-app", ARTIQ_ADMIN_EMAILS: "reviewer@example.com", NEXT_PUBLIC_SUPPORT_EMAIL: "support@example.com", NEXT_PUBLIC_PLATFORM_FEE_RECIPIENT: "0x1111111111111111111111111111111111111111", ARTIQ_AI_PIXEL_SCREENING: "true", SIGHTENGINE_API_USER: "synthetic", SIGHTENGINE_API_SECRET: "synthetic" };
  assert.deepEqual(testnetConfigurationIssues(env), []);
  for (const extra of [{ CRON_SECRET: "" }, { ARTIQ_ORIGIN_VERIFY_SECRET: "" }, { NEXT_PUBLIC_PRIVY_APP_ID: "" }, { ARTIQ_TRUSTED_PROXY: "cloudflare" }, { ARTIQ_AI_PIXEL_SCREENING: "false" }, { ARTIQ_LOCAL_BUILD: "true" }]) assert.ok(testnetConfigurationIssues({ ...env, ...extra }).length);
  assert.ok(testnetConfigurationIssues({ ...env, ARTIQ_SECURITY_REDIS_URL: "https://redis.invalid" }).length);
  assert.deepEqual(testnetConfigurationIssues({ ...env, ARTIQ_SECURITY_REDIS_URL: "https://redis.invalid", ARTIQ_SECURITY_REDIS_TOKEN: "synthetic", ARTIQ_RATE_LIMIT_SECRET: "c".repeat(64) }), []);
});

test("Render refuses vanilla next start while local and production builds keep their normal configuration", async () => {
  const configuration = (await import(new URL("../../next.config.mjs", import.meta.url).href)).default;
  process.env.RENDER = "true"; delete process.env.ARTIQ_RENDER_ORIGIN_GUARD;
  assert.throws(() => configuration("phase-production-server"), /start:render/);
  assert.equal(configuration("phase-production-build").reactStrictMode, true);
  process.env.ARTIQ_RENDER_ORIGIN_GUARD = "1";
  assert.equal(configuration("phase-production-server").reactStrictMode, true);
  delete process.env.RENDER; delete process.env.ARTIQ_RENDER_ORIGIN_GUARD;
  assert.equal(configuration("phase-development-server").reactStrictMode, true);
});
