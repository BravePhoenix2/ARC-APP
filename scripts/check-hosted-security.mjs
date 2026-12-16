// Run with: node --env-file=.env.render.local scripts/check-hosted-security.mjs
// Metadata SELECTs, a Redis PING, and Storage metadata GETs only. No writes.
import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { parse } from "dotenv";
import { postgresConnectionConfiguration } from "../lib/databaseTls.ts";
import { databaseConfiguration } from "../lib/databaseConfig.ts";

const env = process.env;
const result = {};
const code = (error) => ({ error: "Provider verification failed.", code: error?.code || error?.cause?.code || "UNAVAILABLE" });

async function database() {
  const config = databaseConfiguration(env);
  if (config.provider !== "postgresql") throw new Error("Hosted PostgreSQL is required.");
  const models = [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^model (\w+) \{/gm)].map((m) => m[1]);
  const client = new pg.Client({ ...postgresConnectionConfiguration(config.url, env), connectionTimeoutMillis: 15000, query_timeout: 12000 });
  try {
    await client.connect(); await client.query("BEGIN READ ONLY"); await client.query("SET LOCAL statement_timeout='8s'");
    const tables = await client.query(`SELECT c.relname AS table_name, c.relrowsecurity AS rls,
      (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies,
      has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS anon_grants,
      has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS authenticated_grants,
      has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS anon_columns,
      has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS authenticated_columns,
      EXISTS(SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS public_grants
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND c.relkind='r' ORDER BY c.relname`, [config.postgresSchema, models]);
    const unsafe = tables.rows.filter((t) => !t.rls || t.policies || t.anon_grants || t.authenticated_grants || t.anon_columns || t.authenticated_columns || t.public_grants);
    const storage = await client.query("SELECT c.relname AS table_name, c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='storage' AND c.relname IN ('objects','buckets')");
    const role = await client.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    const backendTls = await client.query("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()");
    const migrationRows = await client.query('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled_back FROM "_prisma_migrations"');
    const migrations = readdirSync("prisma/migrations", { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => {
      const checksum = createHash("sha256").update(readFileSync(`prisma/migrations/${entry.name}/migration.sql`)).digest("hex");
      return { name: entry.name, applied: migrationRows.rows.some((row) => row.migration_name === entry.name && row.checksum === checksum && row.finished && !row.rolled_back) };
    });
    result.database = { verifiedTls: client.connection.stream.authorized === true, poolerBackendTls: backendTls.rows[0]?.ssl ?? null, expectedTables: models.length, foundTables: tables.rows.length, unsafeTables: unsafe, role: role.rows[0], storage: storage.rows, migrations };
    if (backendTls.rows[0]?.ssl !== true) {
      result.externalConfigurationRequired = ["Enable Supabase SSL enforcement and verify the pooler-to-database TLS hop."];
      process.exitCode = 1;
    }
    if (migrations.some((migration) => !migration.applied)) process.exitCode = 1;
    await client.query("ROLLBACK");
    if (unsafe.length || tables.rows.length !== models.length || storage.rows.length !== 2 || storage.rows.some((t) => !t.rls || t.policies)) process.exitCode = 1;
  } finally { await client.end().catch(() => {}); }
  const direct = new pg.Client({ ...postgresConnectionConfiguration(env.DIRECT_URL, env), connectionTimeoutMillis: 15000, query_timeout: 12000 });
  try { await direct.connect(); await direct.query("BEGIN READ ONLY"); await direct.query("SELECT 1"); await direct.query("ROLLBACK"); result.migrationConnection = { verifiedTls: direct.connection.stream.authorized === true }; }
  finally { await direct.end().catch(() => {}); }
}

async function storage() {
  const origin = new URL(env.SUPABASE_URL);
  if (origin.protocol !== "https:" || !origin.hostname.endsWith(".supabase.co") || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Unexpected storage endpoint.");
  const endpoint = `${origin.origin}/storage/v1/bucket/${encodeURIComponent(env.ARTIQ_SUPABASE_STORAGE_BUCKET)}`;
  const get = (key) => fetch(endpoint, { headers: { apikey: key, Authorization: `Bearer ${key}` }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000) });
  const current = await get(env.SUPABASE_SERVICE_ROLE_KEY);
  result.storage = { status: current.status };
  if (current.ok) {
    const bucket = await current.json(); Object.assign(result.storage, { private: bucket.public === false, fileSizeLimit: bucket.file_size_limit, allowedMimeTypes: bucket.allowed_mime_types });
    if (bucket.public !== false) process.exitCode = 1;
  } else process.exitCode = 1;
  const old = parse(execFileSync("git", ["show", "02189ce36d062ad0d385a661759397c34f415420:.env.testnet.example"], { stdio: ["ignore", "pipe", "ignore"] }).toString()).SUPABASE_SERVICE_ROLE_KEY;
  const rejected = await get(old); result.legacyCredential = { status: rejected.status, rejected: rejected.status === 401 }; await rejected.body?.cancel();
  if (rejected.status !== 401) process.exitCode = 1;
}

async function redis() {
  const url = new URL(env.ARTIQ_SECURITY_REDIS_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Invalid Redis endpoint.");
  const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${env.ARTIQ_SECURITY_REDIS_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(["PING"]), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000) });
  const body = await response.json(); result.redis = { status: response.status, ping: body.result === "PONG" }; if (!response.ok || body.result !== "PONG") process.exitCode = 1;
}

for (const [label, check] of Object.entries({ database, storage, redis })) {
  try { await check(); } catch (error) { result[label] = code(error); process.exitCode = 1; }
}
console.log(JSON.stringify(result, null, 2));
