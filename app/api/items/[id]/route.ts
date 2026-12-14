import { withAbuseProtection } from "@/lib/abuseProtection";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCreatorSession } from "@/lib/creatorSession";
import { itemMetadataUri } from "@/lib/itemMetadata";
import { publicItemWhere } from "@/lib/publicCatalog";
import { catalogAvailability } from "@/lib/catalogAvailability";
import { hasAiCreationMethod } from "@/lib/aiArtworkPolicy";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

async function handleGET(request: NextRequest, { params: routeParams }: { params: Promise<{ id: string }> }) {
  const params = await routeParams;
  const [publishedItem, session] = await Promise.all([
    prisma.item.findFirst({ where: { AND: [{ id: params.id }, publicItemWhere] }, include: { creator: { select: { id: true, walletAddress: true, username: true } }, collectionImages: { orderBy: { position: "asc" } } } }),
    getCreatorSession(request, false),
  ]);
  let item = publishedItem;
  // A removed art listing stays available privately to its creator and recorded
  // buyer, so moderation cannot erase delivery history or access to proceeds.
  if (!item && session) item = await prisma.item.findFirst({
    where: { id: params.id, itemType: "WEB2_ART", creationMethod: { in: ["AI_GENERATED", "AI_ASSISTED"] },
      ...(!session.isAdmin ? { OR: [{ creatorId: session.userId }, { artOrder: { is: { buyerId: session.userId } } }] } : {}) },
    include: { creator: { select: { id: true, walletAddress: true, username: true } }, collectionImages: { orderBy: { position: "asc" } } },
  });
  if (!item) return NextResponse.json({ error: "Item not found." }, { status: 404, headers });
  let metadataUrl: string | null = null;
  if (item.itemType === "NFT") {
    try { metadataUrl = itemMetadataUri(item); } catch { /* Deployment stays unavailable until a canonical URL exists. */ }
  }
  return NextResponse.json({ item: catalogAvailability(item), isOwner: session?.userId === item.creatorId, metadataUrl,
    restrictedArt: item.itemType === "WEB2_ART" && hasAiCreationMethod(item.creationMethod) }, { headers });
}

export const GET = withAbuseProtection("GET items/[id]", "read", handleGET);
