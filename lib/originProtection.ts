import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

type Environment = Readonly<Record<string, string | undefined>>;
type RequestHeaders = { get(name: string): string | null };

export const ORIGIN_VERIFY_HEADER = "x-artic-origin-verify";
export const ORIGIN_CLIENT_IP_HEADER = "x-artic-client-ip";

export function renderIngressRequired(env: Environment = process.env): boolean {
  return env.RENDER === "true" || env.ARTIQ_TRUSTED_PROXY === "render-cloudflare";
}

function publicOrigin(env: Environment): URL | undefined {
  const value = env.NEXT_PUBLIC_APP_URL;
  if (!value || value !== value.trim()) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
        url.port || isIP(url.hostname) || !url.hostname.includes(".") ||
        /(?:\.localhost$|\.onrender\.com$|\.trycloudflare\.com$)/.test(url.hostname)) return;
    if (env.ARTIQ_APP_ORIGIN?.replace(/\/$/, "") !== url.origin) return;
    return url;
  } catch { return; }
}

/** Static checks only; never include secret values in diagnostics. */
export function renderOriginConfigurationIssues(env: Environment = process.env): string[] {
  const issues: string[] = [];
  if (env.ARTIQ_TRUSTED_PROXY !== "render-cloudflare") issues.push("Render requires ARTIQ_TRUSTED_PROXY=render-cloudflare and the guarded start command.");
  if (!/^[a-f0-9]{64}$/.test(env.ARTIQ_ORIGIN_VERIFY_SECRET || "")) issues.push("Set ARTIQ_ORIGIN_VERIFY_SECRET to a separate random 32-byte lowercase hexadecimal secret.");
  if (!publicOrigin(env)) issues.push("Set matching permanent HTTPS NEXT_PUBLIC_APP_URL and ARTIQ_APP_ORIGIN values for the Cloudflare custom domain.");
  if (env.ARTIQ_ORIGIN_VERIFY_SECRET && [env.CRON_SECRET, env.ARTIQ_RATE_LIMIT_SECRET].includes(env.ARTIQ_ORIGIN_VERIFY_SECRET)) issues.push("Origin, scheduler and rate-limit secrets must be different.");
  return issues;
}

export function normalizeClientIp(candidate: string | null | undefined): string | null {
  if (!candidate || candidate.length > 64 || !isIP(candidate)) return null;
  if (isIP(candidate) === 4) return candidate;
  let normalized: string;
  try { normalized = new URL(`http://[${candidate}]`).hostname.slice(1, -1); }
  catch { return null; }
  if (normalized.startsWith("::ffff:")) {
    const parts = normalized.slice(7).split(":");
    if (parts.length === 2) return `${parseInt(parts[0], 16) >> 8}.${parseInt(parts[0], 16) & 255}.${parseInt(parts[1], 16) >> 8}.${parseInt(parts[1], 16) & 255}`;
  }
  return normalized;
}

type OriginDecision = { allowed: true; clientIp: string; host: string } | { allowed: false; status: 403 | 503 };

/** Neither Host nor a forwarding header authenticates an edge by itself. */
export function verifyRenderOrigin(headers: RequestHeaders, env: Environment = process.env): OriginDecision {
  if (renderOriginConfigurationIssues(env).length) return { allowed: false, status: 503 };
  const supplied = headers.get(ORIGIN_VERIFY_HEADER);
  if (!supplied || !/^[a-f0-9]{64}$/.test(supplied) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(env.ARTIQ_ORIGIN_VERIFY_SECRET!))) return { allowed: false, status: 403 };
  const origin = publicOrigin(env)!;
  const host = headers.get("host")?.toLowerCase();
  if (host !== origin.host && host !== `${origin.host}:443`) return { allowed: false, status: 403 };
  // This custom header is SET from ip.src in our zone. Render's proxy chain and
  // CF-Connecting-IP can describe intermediate edges, so neither is a fallback.
  const clientIp = normalizeClientIp(headers.get(ORIGIN_CLIENT_IP_HEADER));
  return clientIp ? { allowed: true, clientIp, host: origin.host } : { allowed: false, status: 403 };
}

/** Defense in depth for API/cron handlers; the Node entrypoint also guards assets/pages. */
export function renderIngressFailure(headers: RequestHeaders, env: Environment = process.env): Response | undefined {
  if (!renderIngressRequired(env)) return;
  const result = verifyRenderOrigin(headers, env);
  if (!result.allowed) return Response.json({ error: result.status === 503 ? "Origin protection is not configured." : "Forbidden." }, {
    status: result.status, headers: { "Cache-Control": "private, no-store" },
  });
}
