import { NextRequest, NextResponse } from "next/server";
import type { Hash } from "viem";
import { sameOrigin } from "@/lib/walletAuth";
import { getCreatorSession } from "@/lib/creatorSession";
import { limitedJson } from "@/lib/requestBody";
import { protectAccount, withAbuseProtection } from "@/lib/abuseProtection";
import { attachCollectionFactory } from "@/lib/factorySetup";
import { InputValidationError, clientFailure } from "@/lib/inputValidation";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return json({ error: "Invalid request origin." }, 403);
  const session = await getCreatorSession(request);
  if (!session) return json({ error: "Sign in first." }, 401);
  if (!session.walletAddress) return json({ error: "Connect your creator wallet to enable collection controls." }, 403);
  const limited = await protectAccount("transaction", session.userId, "items/[id]/factory-setup", request);
  if (limited) return limited;
  try {
    const body = await limitedJson(request, 4096) as { txHash?: unknown } | null;
    if (typeof body?.txHash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(body.txHash)) throw new InputValidationError("Provide the complete setup transaction hash.");
    const { id } = await params;
    const factory = await attachCollectionFactory(id, session.userId, session.walletAddress, body.txHash as Hash);
    return json({ factory });
  } catch (error) {
    const failure = clientFailure(error, "The collection setup could not be verified. Keep its transaction hash and retry verification.");
    return json({ error: failure.message }, failure.status);
  }
}
export const POST = withAbuseProtection("POST items/[id]/factory-setup", "transaction", handlePOST);
