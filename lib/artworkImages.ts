import showcase from "@/prisma/showcase-artworks.json";

const originals = new Map<string, string>();
for (const artwork of showcase.artworks) {
  if (!artwork.publicDomain) continue;
  const local = `/showcase/${artwork.id}.jpg`;
  originals.set(artwork.imageUrl, local);
  originals.set(artwork.imageUrl.replace("https://thumb.wikimedia.org/", "https://upload.wikimedia.org/"), local);
}

/** Keep the same credited artwork while serving a bundled copy of known public-domain samples. */
export function artworkImageSource(source: string): string {
  return originals.get(source) ?? source;
}
