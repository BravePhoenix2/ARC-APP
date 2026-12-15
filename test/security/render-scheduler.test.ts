import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { runScheduled, type SchedulerEnvironment } from "../../workers/scheduler/index";

function fixture(initial = "") {
  let cursor = initial;
  const writes: string[] = [];
  const env: SchedulerEnvironment = {
    APP_ORIGIN: "https://articmarketplace.xyz", CRON_SECRET: "synthetic-cron-secret-with-at-least-32-characters",
    SCHEDULER_STATE: { get: async () => cursor, put: async (_key, value) => { cursor = value; writes.push(value); } },
  };
  return { env, writes, cursor: () => cursor };
}

test("free scheduler uses the Cloudflare URL, exact bearer auth, bounded timeout and no redirects", async () => {
  const app = fixture(); let calls = 0;
  await runScheduled("*/5 * * * *", app.env, async (input, init) => {
    calls++;
    assert.equal(String(input), "https://articmarketplace.xyz/api/cron/catalog");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${app.env.CRON_SECRET}`);
    assert.equal(new Headers(init?.headers).get("x-artic-origin-verify"), null);
    assert.equal(init?.redirect, "error"); assert.equal(init?.method, "GET"); assert.ok(init?.signal);
    return Response.json({ checked: 18, failed: 0, incomplete: false, nextCursor: null });
  });
  assert.equal(calls, 1); assert.equal(app.writes.length, 0);
  assert.equal("fetch" in worker, false, "there is no public HTTP job trigger");
});

test("large catalogs resume durably with at most one KV write per tick and reset after completion", async () => {
  const app = fixture();
  await runScheduled("*/5 * * * *", app.env, async () => Response.json({ checked: 250, failed: 0, incomplete: true, nextCursor: "item-250" }));
  assert.deepEqual(app.writes, ["item-250"]);
  await runScheduled("*/5 * * * *", app.env, async (input) => {
    assert.equal(new URL(String(input)).searchParams.get("cursor"), "item-250");
    return Response.json({ checked: 12, failed: 0, incomplete: false, nextCursor: null });
  });
  assert.equal(app.cursor(), ""); assert.deepEqual(app.writes, ["item-250", ""]);
});

test("failed, stalled, challenged and malformed jobs preserve their cursor and hide provider details", async () => {
  for (const response of [
    () => new Response("challenge", { status: 503 }),
    () => new Response("<html>challenge</html>", { headers: { "Content-Type": "text/html" } }),
    () => Response.json({ checked: 1, failed: 1, incomplete: false }),
    () => Response.json({ checked: 0, failed: 0, incomplete: true, nextCursor: null }),
    () => Response.json({ checked: 0, failed: 0, incomplete: true, nextCursor: "saved-cursor" }),
    () => Response.json({ checked: 1, failed: 0, incomplete: true, nextCursor: "bad cursor" }),
    () => new Response("x".repeat(4097), { headers: { "Content-Type": "application/json" } }),
  ]) {
    const app = fixture("saved-cursor");
    await assert.rejects(runScheduled("*/5 * * * *", app.env, async () => response()), /^Error: ARTIC_SCHEDULED_JOB_FAILED$/);
    assert.equal(app.cursor(), "saved-cursor"); assert.equal(app.writes.length, 0);
  }
  const app = fixture("saved-cursor");
  await assert.rejects(runScheduled("*/5 * * * *", app.env, async () => { throw new Error(app.env.CRON_SECRET); }), /^Error: ARTIC_SCHEDULED_JOB_FAILED$/);
  assert.equal(app.cursor(), "saved-cursor");
});

test("maintenance is daily, credential-only, and receives no catalog query parameters", async () => {
  const app = fixture("item-250");
  await runScheduled("0 3 * * *", app.env, async (input) => {
    assert.equal(String(input), "https://articmarketplace.xyz/api/cron/maintenance");
    return Response.json({ removedExpiredCredentials: 10 });
  });
  assert.equal(app.cursor(), "item-250"); assert.equal(app.writes.length, 0);
  let calls = 0;
  await runScheduled("* * * * *", app.env, async () => { calls++; return new Response(); });
  assert.equal(calls, 0);
});

test("scheduler refuses a different origin, weak secrets and corrupt stored cursors before making requests", async () => {
  for (const changes of [{ APP_ORIGIN: "https://evil.example" }, { CRON_SECRET: "short" }, { CRON_SECRET: " " + "a".repeat(64) }]) {
    const app = fixture(); let calls = 0;
    await assert.rejects(runScheduled("*/5 * * * *", { ...app.env, ...changes }, async () => { calls++; return new Response(); }), /ARTIC_SCHEDULED_JOB_FAILED/);
    assert.equal(calls, 0);
  }
  const app = fixture("invalid cursor"); let calls = 0;
  await assert.rejects(runScheduled("*/5 * * * *", app.env, async () => { calls++; return new Response(); }), /ARTIC_SCHEDULED_JOB_FAILED/);
  assert.equal(calls, 0);
});
