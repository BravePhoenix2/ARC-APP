import CollectionDetail from "@/components/CollectionDetail";

function decodeCollectionId(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    // Keep the original value for an invalid URL rather than throwing during
    // route rendering. The detail API will return the normal unavailable state.
    return value;
  }
}

export default async function NftDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CollectionDetail id={decodeCollectionId(id)} />;
}
