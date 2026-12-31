import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { getAddress, isAddress } from "viem";

export type PrivyShowcaseIdentity = { privyDid: string; walletAddress: string; expiresAt: number };
type Diagnostic = { stage: "profile"; reason: "http-status" | "oversized" | "missing-body"; upstreamStatus?: number };
export class PrivyShowcaseVerificationError extends Error {
  constructor(message: string, readonly code: string, readonly status = 503, readonly retryAfterSeconds = 0) { super(message); }
}
let verificationKeys: { appId: string; keys: JWTVerifyGetKey } | undefined;

/** The local operator still proves the Privy DID and embedded-wallet link on the server. */
export async function verifyPrivyShowcaseIdentity(
  input: { accessToken: string; walletAddress: string; identityToken?: string | null },
  config: { appId: string; clientId?: string },
  dependencies: { keys?: JWTVerifyGetKey; fetch?: typeof fetch; onDiagnostic?: (value: Diagnostic) => void } = {},
): Promise<PrivyShowcaseIdentity> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(config.appId) || typeof input.accessToken !== "string" || !input.accessToken || input.accessToken.length > 16_000 || !isAddress(input.walletAddress)) throw new Error("Sign in with Privy and select your Privy wallet.");
  if (input.identityToken != null && (typeof input.identityToken !== "string" || !input.identityToken || input.identityToken.length > 24_000)) throw new Error("The Privy identity proof is invalid.");
  if (!dependencies.keys && verificationKeys?.appId !== config.appId) verificationKeys = { appId: config.appId, keys: createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${config.appId}/jwks.json`), { timeoutDuration: 5_000, cooldownDuration: 60_000 }) };
  const options = { algorithms: ["ES256"], issuer: "privy.io", audience: config.appId, requiredClaims: ["iss", "aud", "sub", "iat", "exp"] };
  const keys = dependencies.keys ?? verificationKeys!.keys;
  const { payload } = await jwtVerify(input.accessToken, keys, options);
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.sub !== "string" || !/^did:privy:[a-zA-Z0-9:_-]{1,160}$/.test(payload.sub) || typeof payload.sid !== "string" || !payload.sid || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || payload.iat! > now + 30 || payload.exp! <= payload.iat!) throw new Error("The Privy session is invalid. Sign in again.");
  let accounts: unknown;
  let proofExpiresAt = payload.exp! * 1000;
  if (input.identityToken) {
    // Identity claims are an independently signed account roster, never the
    // unsigned SDK user. Invalid supplied proofs cannot fall back to an API.
    const identity = await jwtVerify(input.identityToken, keys, options);
    if (identity.payload.sub !== payload.sub || !Number.isSafeInteger(identity.payload.iat) || !Number.isSafeInteger(identity.payload.exp) || identity.payload.iat! > now + 30 || identity.payload.exp! <= identity.payload.iat! || typeof identity.payload.linked_accounts !== "string") throw new Error("The Privy identity proof does not match your session.");
    try { accounts = JSON.parse(identity.payload.linked_accounts); } catch { throw new Error("The Privy identity proof has an invalid account roster."); }
    proofExpiresAt = Math.min(proofExpiresAt, identity.payload.exp! * 1000);
  } else {
    // Older apps can still use the authenticated profile API. A provider error
    // must not be described as an expired sign-in or trigger a logout loop.
    const response = await (dependencies.fetch ?? fetch)("https://auth.privy.io/api/v1/users/me", { method: "GET", headers: { Authorization: `Bearer ${input.accessToken}`, "privy-app-id": config.appId, ...(config.clientId ? { "privy-client-id": config.clientId } : {}), Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok || Number(response.headers.get("content-length")) > 65_536 || !response.body) {
      dependencies.onDiagnostic?.({ stage: "profile", reason: !response.ok ? "http-status" : !response.body ? "missing-body" : "oversized", upstreamStatus: response.status });
      const seconds = Number(response.headers.get("retry-after"));
      const retryAfter = response.status === 429 ? Number.isFinite(seconds) && seconds > 0 ? Math.min(300, Math.ceil(seconds)) : 30 : 0;
      await response.body?.cancel();
      throw new PrivyShowcaseVerificationError(response.status === 429 ? "Privy is limiting profile checks. Your sign-in is preserved; wait briefly and retry verification." : "Privy's profile service could not verify the account. Your sign-in is preserved; retry verification.", "PRIVY_PROFILE_UNAVAILABLE", response.status === 429 ? 429 : 503, retryAfter);
    }
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
    try {
      while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > 65_536) { await reader.cancel(); throw new Error("The Privy profile response was too large."); } chunks.push(value); }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    let profile;
    try { profile = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error("Privy's profile service returned invalid account data. Your sign-in is preserved."); }
    if (!profile?.user || profile.user.id !== payload.sub || !Array.isArray(profile.user.linked_accounts) || profile.user.linked_accounts.length > 100) throw new Error("The Privy profile does not match your signed-in account.");
    accounts = profile.user.linked_accounts;
  }
  if (!Array.isArray(accounts) || accounts.length > 100) throw new Error("The Privy identity proof has an invalid account roster.");
  const wallet = getAddress(input.walletAddress).toLowerCase();
  const linked = accounts.some((account: Record<string, unknown>) => {
    const verifiedAt = account?.lv ?? account?.latest_verified_at ?? account?.verified_at;
    const embedded = account?.wallet_client_type === "privy" || (account?.wallet_client_type == null && account?.connector_type === "embedded");
    return account?.type === "wallet" && account.chain_type === "ethereum" && embedded && account.user_can_sign !== false && typeof account.address === "string" && account.address.toLowerCase() === wallet && typeof verifiedAt === "number" && Number.isSafeInteger(verifiedAt) && verifiedAt > 0 && verifiedAt <= now + 30;
  });
  if (!linked) throw new Error("Choose the embedded Privy wallet linked to your signed-in account.");
  return { privyDid: payload.sub, walletAddress: wallet, expiresAt: Math.min(proofExpiresAt, Date.now() + 15 * 60_000) };
}
