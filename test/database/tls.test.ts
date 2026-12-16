import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { X509Certificate } from "node:crypto";
import { postgresConnectionConfiguration, prismaMigrationUrl } from "../../lib/databaseTls";

const pooled = "postgresql://user:private-test-password@aws-0-example.pooler.supabase.com:6543/postgres?sslmode=verify-full";
test("PostgreSQL uses the trusted Supabase CA without URL settings overwriting verified TLS", () => {
  const config = postgresConnectionConfiguration(pooled, {});
  const client = new pg.Client(config);
  assert.equal((client as unknown as { ssl: { rejectUnauthorized: boolean } }).ssl.rejectUnauthorized, true);
  assert.equal(config.ssl.ca && new X509Certificate(config.ssl.ca).fingerprint256, "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
  assert.equal(new URL(config.connectionString).searchParams.has("sslmode"), false);
  assert.equal(new URL(config.connectionString).port, "6543");
  assert.equal(postgresConnectionConfiguration("postgresql://user:password@db.example/app", {}).ssl.rejectUnauthorized, true);
});
test("insecure TLS switches and missing trust files fail closed without exposing connection credentials", () => {
  for (const query of ["sslmode=disable", "sslmode=no-verify", "sslaccept=accept_invalid_certs", "ssl=false", "uselibpqcompat=true&sslmode=require"]) {
    assert.throws(() => postgresConnectionConfiguration(pooled.split("?")[0] + "?" + query, {}), (error: Error) => !error.message.includes("private-test-password"));
  }
  assert.throws(() => postgresConnectionConfiguration(pooled, { NODE_TLS_REJECT_UNAUTHORIZED: "0" }));
  assert.throws(() => postgresConnectionConfiguration(pooled, { ARTIQ_DATABASE_CA_FILE: "/missing/secret-ca.crt" }), (error: Error) => !error.message.includes("secret-ca"));
});
test("Prisma migrations retain the session endpoint and require strict CA-verified TLS", () => {
  const url = new URL(prismaMigrationUrl(pooled.replace(":6543", ":5432") + "&schema=public", {}));
  assert.equal(url.port, "5432"); assert.equal(url.searchParams.get("schema"), "public");
  assert.equal(url.searchParams.get("sslmode"), "require"); assert.equal(url.searchParams.get("sslaccept"), "strict");
  assert.match(url.searchParams.get("sslcert")!, /supabase-root-2021\.crt$/);
});
