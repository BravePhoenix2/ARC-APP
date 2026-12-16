import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { X509Certificate } from "node:crypto";

type Environment = Readonly<Record<string, string | undefined>>;
const bundledCa = "config/certificates/supabase-root-2021.crt";

function configuration(url: string, env: Environment) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("TLS certificate verification must stay enabled.");
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Invalid PostgreSQL connection configuration."); }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname) throw new Error("Invalid PostgreSQL connection configuration.");
  if (parsed.searchParams.getAll("sslmode").some((mode) => mode !== "verify-full" && mode !== "require") ||
      parsed.searchParams.getAll("sslaccept").some((mode) => mode !== "strict") ||
      parsed.searchParams.has("ssl") || parsed.searchParams.has("uselibpqcompat")) {
    throw new Error("PostgreSQL requires certificate and hostname verified TLS.");
  }
  // Never let pg-connection-string replace the explicit verified ssl object.
  // Prisma's sslcert parameter has a different meaning from node-postgres'.
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (/^ssl/i.test(key)) parsed.searchParams.delete(key);
  }
  const supabase = parsed.hostname.endsWith(".pooler.supabase.com") || /^db\.[a-z0-9]+\.supabase\.co$/.test(parsed.hostname);
  const caFile = env.ARTIQ_DATABASE_CA_FILE?.trim() || (supabase ? bundledCa : undefined);
  let ca: string | undefined;
  if (caFile) {
    try {
      ca = readFileSync(resolve(caFile), "utf8");
      const certificate = new X509Certificate(ca);
      if (!certificate.ca || Date.parse(certificate.validFrom) > Date.now() || Date.parse(certificate.validTo) <= Date.now()) throw new Error();
    } catch { throw new Error("The PostgreSQL CA certificate is missing, invalid or expired."); }
  }
  return { parsed, ca, caFile: caFile ? resolve(caFile) : undefined };
}

/** All PostgreSQL callers use verified TLS; local SQLite never calls this. */
export function postgresConnectionConfiguration(url: string, env: Environment = process.env) {
  const { parsed, ca } = configuration(url, env);
  return { connectionString: parsed.href, ssl: { rejectUnauthorized: true as const, ...(ca ? { ca } : {}) } };
}

/** Prisma's native migration engine uses require + strict, with an explicit CA. */
export function prismaMigrationUrl(url: string, env: Environment = process.env) {
  const { parsed, caFile } = configuration(url, env);
  parsed.searchParams.set("sslmode", "require");
  parsed.searchParams.set("sslaccept", "strict");
  if (caFile) parsed.searchParams.set("sslrootcert", caFile);
  return parsed.href;
}
