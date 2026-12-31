import type { PrismaClient, Prisma } from "../lib/generated/prisma/client";
import sources from "./showcase-artworks.json";

const HOUR = 3_600_000;
const artworks = new Map(sources.artworks.map((artwork) => [artwork.id, artwork]));

function artwork(id: number) {
  const work = artworks.get(id);
  if (!work?.publicDomain || !work.imageUrl) throw new Error("Showcase artwork requires a verified public-domain image.");
  return work;
}

export function showcaseImageUrl(id: number) {
  artwork(id);
  return `/showcase/${id}.jpg`;
}

export const showcaseCreators = [
  { id: "seed-creator-painted-light", username: "Artic Showcase · Painted Light", cover: 16568,
    bio: "A showcase of light, landscape, and the everyday, from Monet’s floating gardens to Van Gogh’s intimate interiors. Historical artworks are credited on each piece. This is a curatorial sample profile, not an artist account or a seller of the original works." },
  { id: "seed-creator-form-fibre", username: "Artic Showcase · Form & Fibre", cover: 154908,
    bio: "Pattern, texture, and objects with a story. Explore historic textiles, porcelain, and woodblock prints through public-domain images from open-access museum collections. A sample gallery profile; the museum’s objects are not offered for sale." },
  { id: "seed-creator-editions", username: "Artic Showcase · Editions", cover: 8991,
    bio: "Colour in motion. An illustrated introduction to collectible and edition formats, using credited public-domain artwork. These collections are display concepts awaiting creation, with illustrative Testnet pricing and no live mint." },
  { id: "seed-creator-studio", username: "Artic Showcase · Studio", cover: 109819,
    bio: "A place to imagine belonging. Sample membership and soulbound collections explore how art can become a community identity. Display concepts only: no membership access, credentials, or other benefits are being sold or promised." },
] as const;

type ShowcaseItem = {
  id: string; title: string; work: number; creator: number; description: string; price: number;
} & ({ type: "WEB2_ART"; category: "PAINTING" | "RUG" | "OTHER" }
  | { type: "NFT"; kind: "COLLECTIBLE" | "EDITION" | "MEMBERSHIP" | "SOULBOUND"; symbol: string; supply: number; series?: number[] });

export const showcaseItems: ShowcaseItem[] = [
  { id: "seed-art-water-lilies", title: "Water Lilies", work: 16568, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 240,
    description: "Rose, violet, and blue drift across a garden reflected in water. Monet turns the pond’s surface into a quiet world of its own, with each brushstroke leaving room for another look." },
  { id: "seed-nft-Telescope Study No. 3", title: "Chromatic Echoes", work: 8991, creator: 2, type: "NFT", kind: "COLLECTIBLE", symbol: "ECHO", price: 12, supply: 3, series: [8991, 8987, 8980],
    description: "Three encounters with Kandinsky’s electric colour: sweeping lines, unexpected rhythms, and landscapes on the edge of abstraction. A collectible-format showcase with a different credited artwork for each numbered image." },
  { id: "seed-art-Midnight Study", title: "The Bedroom", work: 28560, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 320,
    description: "A yellow bed, blue walls, and an invitation to slow down. Van Gogh’s familiar room feels both intimate and wonderfully strange, held together by expressive colour and an offbeat perspective." },
  { id: "seed-nft-Ascent", title: "The Shape of Colour", work: 109819, creator: 2, type: "NFT", kind: "COLLECTIBLE", symbol: "SHAPE", price: 18, supply: 2, series: [109819, 65821],
    description: "Primary colours find their balance in Mondrian’s precise geometry. Two public-domain works introduce a collectible collection built around line, space, and the pleasure of looking closely." },
  { id: "seed-art-great-wave", title: "The Great Wave", work: 24645, creator: 1, type: "WEB2_ART", category: "OTHER", price: 180,
    description: "An indigo wave curls above tiny boats while Mount Fuji rests on the horizon. Hokusai’s woodblock print holds movement and stillness in one unforgettable composition." },
  { id: "seed-art-Woven Horizon", title: "Woven in Crimson", work: 137340, creator: 1, type: "WEB2_ART", category: "RUG", price: 480,
    description: "A richly patterned sixteenth-century carpet, woven in wool and cotton. Repeating forms and warm colour bring a sense of rhythm to a piece made to be lived with and looked at." },
  { id: "seed-nft-Reaching Hand", title: "Blue Hour Editions", work: 56905, creator: 2, type: "NFT", kind: "EDITION", symbol: "BLUE", price: 8, supply: 100,
    description: "Sea and sky dissolve into blue, punctuated by the warmth of distant lights. This edition-format concept brings Whistler’s atmospheric nocturne into a shared visual collection." },
  { id: "seed-art-paris-in-rain", title: "Paris, After the Rain", work: 20684, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 360,
    description: "Silver streets, dark umbrellas, and a city caught between conversations. Caillebotte’s expansive Paris scene makes a rainy afternoon feel quietly cinematic." },
  { id: "seed-nft-Pencil & Aperture", title: "Garden After Rain", work: 14586, creator: 2, type: "NFT", kind: "EDITION", symbol: "GARDEN", price: 10, supply: 50,
    description: "A sunlit garden becomes a world of green, gold, and winding brushwork. An edition-format showcase of Van Gogh’s landscape, made for exploring the relationship between one image and many collectors." },
  { id: "seed-art-two-sisters", title: "Two Sisters, On the Terrace", work: 14655, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 280,
    description: "Bright hats, a basket of wool, and a terrace surrounded by soft spring colour. Renoir’s double portrait pairs lively detail with the easy warmth of an afternoon outside." },
  { id: "seed-art-Pigment Set — Aurora", title: "Porcelain, in White", work: 151444, creator: 1, type: "WEB2_ART", category: "OTHER", price: 165,
    description: "A Korean porcelain jar brings a generous silhouette and a quiet glaze into focus. An exercise in restraint, balance, and the sculptural beauty of an everyday vessel." },
  { id: "seed-nft-studio-circle", title: "The Studio Circle", work: 8980, creator: 3, type: "NFT", kind: "MEMBERSHIP", symbol: "CIRCLE", price: 15, supply: 250,
    description: "An imagined meeting place for people who see colour a little differently. Kandinsky’s landscape sets the mood for this membership-format showcase. It demonstrates the format; no events, access, or member benefits are included." },
  { id: "seed-art-quiet-ritual", title: "A Quiet Ritual", work: 111442, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 225,
    description: "Patterned fabric, a bowl of water, and a tender everyday moment. Mary Cassatt’s The Child’s Bath finds its beauty in care, observation, and the closeness of two figures." },
  { id: "seed-nft-first-light", title: "First Light", work: 8987, creator: 3, type: "NFT", kind: "SOULBOUND", symbol: "LIGHT", price: 0, supply: 500,
    description: "A bright green centre holds a constellation of gestures and colours together. A soulbound-format concept for imagining a personal creative milestone; this display entry does not issue a credential or an on-chain token." },
  { id: "seed-art-Loomed Fragment", title: "Threads of Time", work: 154908, creator: 1, type: "WEB2_ART", category: "RUG", price: 390,
    description: "Wool pile, hand-knotted rhythm, and a richly worked field of pattern. This historic carpet rewards both a first glance across the room and a closer look at the craft within its borders." },
  { id: "seed-nft-after-hours", title: "After Hours Society", work: 144467, creator: 3, type: "NFT", kind: "MEMBERSHIP", symbol: "HOURS", price: 20, supply: 150,
    description: "Trees and their reflections draw a dark rhythm across Mondrian’s Dutch landscape. A membership-format concept for an imaginary evening salon, with no real access or benefits attached." },
  { id: "seed-art-basket-of-apples", title: "The Basket of Apples", work: 111436, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 260,
    description: "A tilted basket, a rumpled cloth, and apples that almost roll out of the frame. Cezanne turns a tabletop into a lively arrangement of shape, weight, and warm colour." },
  { id: "seed-nft-colour-observer", title: "Colour Observer", work: 8983, creator: 3, type: "NFT", kind: "SOULBOUND", symbol: "LOOK", price: 0, supply: 500,
    description: "A journey through bold colour, expressive marks, and Kandinsky’s imagined landscape. This soulbound-format showcase explores a creative identity that stays with its recipient; no token or qualification is issued." },
  { id: "seed-art-blue-and-gold", title: "Nocturne in Blue & Gold", work: 56905, creator: 0, type: "WEB2_ART", category: "PAINTING", price: 295,
    description: "A harbour reduced to atmosphere: the water is calm, the horizon is soft, and gold lights hover against the evening blue. A small moment of stillness in a busy gallery." },
  { id: "seed-art-delft-blue", title: "The Blue Dragon", work: 153401, creator: 1, type: "WEB2_ART", category: "OTHER", price: 145,
    description: "A dragon winds around an eighteenth-century Korean porcelain jar in underglaze blue. Historic craftsmanship meets the enduring appeal of blue and white." },
];

function description(item: ShowcaseItem) {
  const work = artwork(item.work);
  return `${item.description}\n\nArtic showcase · Display sample with illustrative Testnet pricing. ${item.type === "NFT" ? "This collection has no deployed contract and cannot be minted." : "The original artwork is not for sale and checkout is unavailable."}\n\nArtwork: ${work.title} — ${work.artist}, ${work.date}. ${work.medium}.\nPublic-domain image (${work.imageLicense}). Collection: ${work.museum}. Source: ${work.sourceUrl}\nImage credit: ${work.imageSource}`;
}

/** Update only reserved sample IDs; never modify connected or purchased works. */
export async function seedShowcase(db: PrismaClient, now = new Date()) {
  return db.$transaction(async (tx) => {
    for (const creator of showcaseCreators) {
      const existing = await tx.user.findUnique({ where: { id: creator.id }, select: { privyId: true, email: true, walletAddress: true } });
      if (existing && (existing.privyId || existing.email || existing.walletAddress)) throw new Error("A showcase profile is linked to a real account; no changes were made.");
      const data = { username: creator.username, bio: creator.bio, avatarUrl: showcaseImageUrl(creator.cover), isCreator: true };
      await tx.user.upsert({ where: { id: creator.id }, create: { id: creator.id, ...data }, update: data });
    }
    let populated = 0;
    let skipped = 0;
    for (const [index, item] of showcaseItems.entries()) {
      const existing = await tx.item.findUnique({ where: { id: item.id }, select: {
        contractAddress: true, artListingId: true, submission: { select: { id: true } },
        artOrder: { select: { id: true } }, creationPayment: { select: { itemId: true } },
      } });
      if (existing && (existing.contractAddress || existing.artListingId || existing.submission || existing.artOrder || existing.creationPayment)) { skipped++; continue; }
      const images = item.type === "NFT" ? item.series ?? [item.work] : [];
      const data: Prisma.ItemUncheckedCreateInput = {
        title: item.title, description: description(item), imageUrl: showcaseImageUrl(item.work),
        itemType: item.type, creatorId: showcaseCreators[item.creator].id, creationMethod: "HUMAN",
        imageCount: images.length || 1, sold: false, mintedCount: 0, rarities: [],
        ...(item.type === "NFT" ? {
          nftKind: item.kind, symbol: item.symbol, mintPriceUsdc: item.price, priceUsdc: null,
          status: "UPCOMING", mintStartTime: null, maxSupply: item.supply, maxPerWallet: Math.min(5, item.supply), royaltyBps: 0,
          attributes: [{ trait_type: "Collection", value: "Artic Showcase" }, { trait_type: "Artwork by", value: artwork(item.work).artist }, { trait_type: "Format", value: item.kind }],
        } : { category: item.category, priceUsdc: item.price, quantityAvailable: 0 }),
      };
      await tx.item.upsert({ where: { id: item.id }, create: { id: item.id, ...data, createdAt: new Date(now.getTime() - (index + 2) * HOUR) }, update: data });
      for (const [position, workId] of images.entries()) {
        const image = { imageUrl: showcaseImageUrl(workId), filename: `${artwork(workId).title}.jpg` };
        await tx.collectionImage.upsert({ where: { itemId_position: { itemId: item.id, position: position + 1 } },
          create: { itemId: item.id, position: position + 1, ...image }, update: image });
      }
      populated++;
    }
    // Retire the old seed's fabricated mint; real activity is never seeded.
    await tx.activity.deleteMany({ where: { id: "seed-activity-1", itemId: "seed-nft-Ascent", user: { walletAddress: "0x3333333333333333333333333333333333cccc" } } });
    return { populated, skipped, artworkListings: showcaseItems.filter((item) => item.type === "WEB2_ART").length, nftCollections: showcaseItems.filter((item) => item.type === "NFT").length };
  }, { maxWait: 10_000, timeout: 60_000 });
}
