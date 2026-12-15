type CursorStore = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
};
export type SchedulerEnvironment = { APP_ORIGIN: string; CRON_SECRET: string; SCHEDULER_STATE: CursorStore };
const cursorKey = "catalog-cursor";
const cursorPattern = /^[a-zA-Z0-9_-]{1,191}$/;

async function smallJson(response: Response): Promise<unknown> {
  if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/json") || !response.body) {
    await response.body?.cancel();
    throw new Error("INVALID_JOB_RESPONSE");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) { await reader.cancel(); throw new Error("INVALID_JOB_RESPONSE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** One bounded job per invocation. Only aggregate results are logged. */
export async function runScheduled(cron: string, env: SchedulerEnvironment, fetchJob: typeof fetch = fetch): Promise<void> {
  if (!["*/5 * * * *", "0 3 * * *"].includes(cron)) return;
  try {
    if (env.APP_ORIGIN !== "https://articmarketplace.xyz" || !env.CRON_SECRET || env.CRON_SECRET.length < 32 ||
        /\s/.test(env.CRON_SECRET) || !env.SCHEDULER_STATE) throw new Error("INVALID_SCHEDULER_CONFIGURATION");
    const catalog = cron === "*/5 * * * *";
    const cursor = catalog ? await env.SCHEDULER_STATE.get(cursorKey) || "" : "";
    if (cursor && !cursorPattern.test(cursor)) throw new Error("INVALID_CURSOR");
    const url = new URL(catalog ? "/api/cron/catalog" : "/api/cron/maintenance", env.APP_ORIGIN);
    if (cursor) url.searchParams.set("cursor", cursor);
    // Public Cloudflare hostname only. Its Transform Rule supplies origin auth;
    // this Worker never receives the origin secret and never follows redirects.
    const response = await fetchJob(url, {
      method: "GET", redirect: "error", cache: "no-store",
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
      signal: AbortSignal.timeout(120_000),
    });
    if (response.status !== 200) { await response.body?.cancel(); throw new Error("JOB_FAILED"); }
    const body = await smallJson(response);
    if (!body || typeof body !== "object") throw new Error("INVALID_JOB_RESPONSE");
    if (catalog) {
      const result = body as { checked?: unknown; failed?: unknown; incomplete?: unknown; nextCursor?: unknown };
      if (!Number.isInteger(result.checked) || Number(result.checked) < 0 || Number(result.checked) > 250 ||
          result.failed !== 0 || typeof result.incomplete !== "boolean" ||
          (!result.incomplete && result.nextCursor !== null) || (result.incomplete && result.checked === 0)) throw new Error("INVALID_JOB_RESPONSE");
      const next = result.incomplete ? result.nextCursor : "";
      if (typeof next !== "string" || (result.incomplete && (!cursorPattern.test(next) || next === cursor))) throw new Error("NONADVANCING_CURSOR");
      // At most one KV write per five-minute tick, <=288/day. Failed requests
      // leave the original cursor intact and are retried on the next tick.
      if (next !== cursor) await env.SCHEDULER_STATE.put(cursorKey, next);
      console.info(JSON.stringify({ event: "catalog_sync", checked: result.checked, incomplete: result.incomplete }));
    } else {
      const result = body as { removedExpiredCredentials?: unknown };
      if (!Number.isInteger(result.removedExpiredCredentials) || Number(result.removedExpiredCredentials) < 0) throw new Error("INVALID_JOB_RESPONSE");
      console.info(JSON.stringify({ event: "credential_maintenance", removed: result.removedExpiredCredentials }));
    }
  } catch {
    // Do not propagate provider errors, URLs, credentials, headers or payloads.
    throw new Error("ARTIC_SCHEDULED_JOB_FAILED");
  }
}

export default {
  async scheduled(controller: { cron: string }, env: SchedulerEnvironment): Promise<void> {
    await runScheduled(controller.cron, env);
  },
};
