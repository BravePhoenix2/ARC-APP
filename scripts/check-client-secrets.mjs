import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "dotenv";

const privateName = /SECRET|PASSWORD|TOKEN|PRIVATE_KEY|SERVICE_ROLE_KEY|API_KEY|ACCESS_KEY|SIGHTENGINE_API_USER/;

export function clientSecretLeaks(files, environments) {
  const secrets = new Map();
  for (const env of environments) for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || !value || key.startsWith("NEXT_PUBLIC_")) continue;
    let secret = value;
    if (["DATABASE_URL", "DIRECT_URL"].includes(key)) {
      try { secret = decodeURIComponent(new URL(value).password); } catch { continue; }
    } else if (!privateName.test(key)) continue;
    if (secret.length < 8) continue;
    secrets.set(secret, key); secrets.set(encodeURIComponent(secret), key);
  }
  const leaks = [];
  for (const file of files) {
    const data = readFileSync(file);
    const keys = new Set();
    for (const [secret, key] of secrets) if (data.includes(Buffer.from(secret))) keys.add(key);
    const text = data.toString("utf8");
    if (/sb_secret_[A-Za-z0-9_-]{16,256}/.test(text)) keys.add("SUPABASE_SECRET_FORMAT");
    for (const match of text.matchAll(/eyJ[A-Za-z0-9_-]{8,128}\.[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{12,1024}/g)) {
      try { if (JSON.parse(Buffer.from(match[0].split(".")[1], "base64url").toString()).role === "service_role") keys.add("SUPABASE_SERVICE_ROLE_JWT"); } catch { /* Not a JWT. */ }
    }
    if (keys.size) leaks.push({ file, variables: [...keys].sort() });
  }
  return leaks;
}

function filesBelow(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const file = join(root, entry.name);
    return entry.isDirectory() ? filesBelow(file) : entry.isFile() ? [file] : [];
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const root = process.cwd();
  const build = resolve(root, process.env.ARTIQ_LOCAL_BUILD === "true" ? ".next-local" : process.env.ARTIQ_SHARED_BUILD === "true" ? process.env.ARTIQ_SHARED_BUILD_SLOT === "b" ? ".next-preview-b" : ".next-preview" : ".next");
  if (!existsSync(join(build, "BUILD_ID"))) throw new Error("Build production assets before checking browser secrets.");
  const environments = [process.env, ...readdirSync(root).filter((name) => name.startsWith(".env") && statSync(join(root, name)).isFile()).map((name) => parse(readFileSync(join(root, name))))];
  const files = [...filesBelow(join(build, "static")), ...filesBelow(join(root, "public")), ...filesBelow(join(build, "server/app")).filter((file) => /\.(html|rsc)$/.test(file))];
  const leaks = clientSecretLeaks(files, environments);
  if (leaks.length) { console.error(JSON.stringify({ error: "Server credentials found in browser assets.", findings: leaks })); process.exitCode = 1; }
  else console.log(`Browser-secret checks passed (${files.length} assets; no credential values displayed).`);
}
