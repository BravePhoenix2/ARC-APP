import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { PrivyShowcaseVerificationError, verifyPrivyShowcaseIdentity } from "../../lib/privyShowcaseIdentity";

const appId = "clprivyshowcasetest00000001";
const privyDid = "did:privy:showcase-test-user";
const wallet = "0x1111111111111111111111111111111111111111";
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let keys: ReturnType<typeof createLocalJWKSet>;
before(async () => { pair = await generateKeyPair("ES256"); keys = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), alg: "ES256", kid: "showcase" }] }); });
async function token(changes: JWTPayload = {}, key = pair.privateKey) { const now = Math.floor(Date.now() / 1000); return new SignJWT({ iss: "privy.io", aud: appId, sub: privyDid, sid: "signed-session", iat: now, exp: now + 3600, ...changes }).setProtectedHeader({ alg: "ES256", kid: "showcase" }).sign(key); }
function linked(changes: Record<string, unknown> = {}) { return { type: "wallet", address: wallet, chain_type: "ethereum", wallet_client_type: "privy", latest_verified_at: Math.floor(Date.now() / 1000) - 1, ...changes }; }
function fixture(accounts = [linked()], subject = privyDid) {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (url, init) => { requests.push({ url: String(url), init }); return Response.json({ user: { id: subject, linked_accounts: accounts } }); };
  return { requests, fetcher };
}

test("Privy activation verifies the signed DID and embedded-wallet link using the authenticated profile", async () => {
  const accessToken = await token(); const view = fixture();
  const identity = await verifyPrivyShowcaseIdentity({ accessToken, walletAddress: wallet }, { appId, clientId: "public-client" }, { keys, fetch: view.fetcher });
  assert.equal(identity.privyDid, privyDid); assert.equal(identity.walletAddress, wallet); assert.ok(identity.expiresAt > Date.now());
  assert.equal(view.requests.length, 1); assert.equal(view.requests[0].url, "https://auth.privy.io/api/v1/users/me");
  const headers = new Headers(view.requests[0].init?.headers); assert.equal(headers.get("Authorization"), `Bearer ${accessToken}`); assert.equal(headers.get("privy-client-id"), "public-client");
  assert.equal(view.requests[0].init?.redirect, "error"); assert.equal(view.requests[0].init?.cache, "no-store");
  assert.deepEqual(Object.keys(identity).sort(), ["expiresAt", "privyDid", "walletAddress"]);
});

test("forged, expired, wrong-audience and malformed session proofs never reach the profile API", async () => {
  const attacker = await generateKeyPair("ES256");
  for (const accessToken of [await token({}, attacker.privateKey), await token({ aud: "different-app" }), await token({ iss: "foreign.example" }), await token({ exp: Math.floor(Date.now() / 1000) - 1 }), await token({ sid: null }), "not-a-token"]) {
    const view = fixture(); await assert.rejects(verifyPrivyShowcaseIdentity({ accessToken, walletAddress: wallet }, { appId }, { keys, fetch: view.fetcher })); assert.equal(view.requests.length, 0);
  }
});

test("external wallets, unverified links, non-signable wallets and another user's profile cannot own activation", async () => {
  for (const changes of [{ wallet_client_type: "metamask" }, { address: "0x2222222222222222222222222222222222222222" }, { latest_verified_at: 0 }, { user_can_sign: false }, { chain_type: "solana" }]) {
    const view = fixture([linked(changes)]); await assert.rejects(verifyPrivyShowcaseIdentity({ accessToken: await token(), walletAddress: wallet }, { appId }, { keys, fetch: view.fetcher }), /embedded Privy wallet/);
  }
  const foreign = fixture([linked()], "did:privy:another-user"); await assert.rejects(verifyPrivyShowcaseIdentity({ accessToken: await token(), walletAddress: wallet }, { appId }, { keys, fetch: foreign.fetcher }), /does not match/);
});

test("provider errors and oversized profiles fail closed without echoing access tokens", async () => {
  const accessToken = await token();
  for (const response of [new Response("Unavailable", { status: 503 }), new Response("x", { headers: { "content-length": "999999" } }), new Response("x".repeat(65_537))]) {
    await assert.rejects(verifyPrivyShowcaseIdentity({ accessToken, walletAddress: wallet }, { appId }, { keys, fetch: async () => response }), (error: Error) => { assert.equal(error.message.includes(accessToken), false); return true; });
  }
});

test("signed identity proofs verify the wallet without calling an unavailable profile API", async () => {
  const accessToken = await token();
  const expiry = Math.floor(Date.now() / 1000) + 120;
  const identityToken = await token({ sid: undefined, exp: expiry, linked_accounts: JSON.stringify([linked({ latest_verified_at: undefined, lv: Math.floor(Date.now() / 1000) - 1, user_can_sign: undefined })]) });
  let requests = 0;
  const identity = await verifyPrivyShowcaseIdentity({ accessToken, identityToken, walletAddress: wallet }, { appId }, { keys, fetch: async () => { requests++; return new Response(null, { status: 403 }); } });
  assert.equal(identity.privyDid, privyDid); assert.equal(identity.walletAddress, wallet); assert.equal(identity.expiresAt, expiry * 1000); assert.equal(requests, 0);
});

test("invalid, expired, foreign and mismatched identity proofs cannot downgrade to a profile lookup", async () => {
  const attacker = await generateKeyPair("ES256");
  const claims = { linked_accounts: JSON.stringify([linked()]) };
  const accessToken = await token();
  for (const identityToken of ["invalid", await token(claims, attacker.privateKey), await token({ ...claims, sub: "did:privy:another-user" }), await token({ ...claims, aud: "foreign-app" }), await token({ ...claims, exp: Math.floor(Date.now() / 1000) - 1 }), await token({ linked_accounts: "malformed" }), await token({ linked_accounts: JSON.stringify([linked({ wallet_client_type: "metamask", connector_type: "embedded" })]) })]) {
    const view = fixture(); await assert.rejects(verifyPrivyShowcaseIdentity({ accessToken, identityToken, walletAddress: wallet }, { appId }, { keys, fetch: view.fetcher })); assert.equal(view.requests.length, 0);
  }
});

test("profile rate limits keep the sign-in and return safe retry diagnostics", async () => {
  const diagnostics: unknown[] = [];
  const accessToken = await token();
  await assert.rejects(verifyPrivyShowcaseIdentity({ accessToken, walletAddress: wallet }, { appId }, { keys, fetch: async () => new Response(null, { status: 429, headers: { "Retry-After": "45" } }), onDiagnostic: (value) => { diagnostics.push(value); } }), (error: PrivyShowcaseVerificationError) => {
    assert.equal(error.status, 429); assert.equal(error.retryAfterSeconds, 45); assert.equal(error.code, "PRIVY_PROFILE_UNAVAILABLE"); assert.match(error.message, /sign-in is preserved/); assert.doesNotMatch(error.message, /Sign in again/); return true;
  });
  assert.deepEqual(diagnostics, [{ stage: "profile", reason: "http-status", upstreamStatus: 429 }]); assert.equal(JSON.stringify(diagnostics).includes(accessToken), false);
});
