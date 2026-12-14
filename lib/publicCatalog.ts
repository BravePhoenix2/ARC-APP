import type { Prisma } from "@/lib/generated/prisma/client";

/** Exclude unverified NFT imports and AI-classified original art from discovery. */
export const publicItemWhere = {
  NOT: [
    { itemType: "NFT", submission: { is: { contractAddress: { not: null } } } },
    { itemType: "WEB2_ART", creationMethod: { in: ["AI_GENERATED", "AI_ASSISTED"] } },
  ],
} satisfies Prisma.ItemWhereInput;

/** Shared public projection: no emails, private submissions, or delivery records. */
export const publicCatalogSelect = {
  id: true, itemType: true, title: true, description: true, imageUrl: true,
  mintPriceUsdc: true, priceUsdc: true, status: true, category: true, sold: true,
  createdAt: true, mintStartTime: true, rarities: true, contractAddress: true, creationMethod: true,
  creator: { select: { id: true, username: true, walletAddress: true } },
} as const;

/** Cards need launch/supply data, but not the collection's deployment metadata. */
export const publicCatalogCardSelect = {
  ...publicCatalogSelect,
  nftKind: true, maxSupply: true, mintedCount: true, creationMethod: true,
} as const;
