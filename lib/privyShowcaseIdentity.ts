import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { getAddress, isAddress } from "viem";

export type PrivyShowcaseIdentity = { privyDid: string; walletAddress: string; expiresAt: number };
let verificationKeys: { appId: string; keys: JWTVerifyGetKey } | undefined;

/** The local operator still proves the Privy DID and embedded-wallet link on the server. */
export async function verifyPrivyShowcaseIdentity(
  input: { accessToken: string; walletAddress: string },
  config: { appId: string; clientId?: string },
  dependencies: { keys?: JWTVerifyGetKey; fetch?: typeof fetch } = {},
): Promise<PrivyShowcaseIdentity> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(config.appId) || typeof input.accessToken !== "string" || !input.accessToken || input.accessToken.length > 16_000 || !isAddress(input.walletAddress)) throw new Error("Sign in with Privy and select your Privy wallet.");
  if (!dependencies.keys && verificationKeys?.appId !== config.appId) verificationKeys = { appId: config.appId, keys: createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${config.appId}/jwks.json`), { timeoutDuration: 5_000, cooldownDuration: 60_000 }) };
  const { payload } = await jwtVerify(input.accessToken, dependencies.keys ?? verificationKeys!.keys, { algorithms: ["ES256"], issuer: "privy.io", audience: config.appId, requiredClaims: ["iss", "aud", "sub", "iat", "exp"] });
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.sub !== "string" || !/^did:privy:[a-zA-Z0-9:_-]{1,160}$/.test(payload.sub) || typeof payload.sid !== "string" || !payload.sid || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || payload.iat! > now + 30 || payload.exp! <= payload.iat!) throw new Error("The Privy session is invalid. Sign in again.");
  // Access tokens prove the user, while the authenticated profile proves which
  // embedded wallet that user can sign with. Browser-supplied profiles are ignored.
  const response = await (dependencies.fetch ?? fetch)("https://auth.privy.io/api/v1/users/me", { method: "GET", headers: { Authorization: `Bearer ${input.accessToken}`, "privy-app-id": config.appId, ...(config.clientId ? { "privy-client-id": config.clientId } : {}), Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok || Number(response.headers.get("content-length")) > 65_536 || !response.body) { await response.body?.cancel(); throw new Error("Your Privy account could not be verified. Sign in again and retry."); }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > 65_536) { await reader.cancel(); throw new Error("The Privy profile response was too large."); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const profile = JSON.parse(new TextDecoder().decode(bytes));
  if (!profile?.user || profile.user.id !== payload.sub || !Array.isArray(profile.user.linked_accounts) || profile.user.linked_accounts.length > 100) throw new Error("The Privy profile does not match your signed-in account.");
  const wallet = getAddress(input.walletAddress).toLowerCase();
  const linked = profile.user.linked_accounts.some((account: Record<string, unknown>) => {
    const verifiedAt = account?.lv ?? account?.latest_verified_at ?? account?.verified_at;
    return account?.type === "wallet" && account.chain_type === "ethereum" && account.wallet_client_type === "privy" && account.user_can_sign !== false && typeof account.address === "string" && account.address.toLowerCase() === wallet && typeof verifiedAt === "number" && Number.isSafeInteger(verifiedAt) && verifiedAt > 0 && verifiedAt <= now + 30;
  });
  if (!linked) throw new Error("Choose the embedded Privy wallet linked to your signed-in account.");
  return { privyDid: payload.sub, walletAddress: wallet, expiresAt: Math.min(payload.exp! * 1000, Date.now() + 15 * 60_000) };
}
