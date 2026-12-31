"use client";

import Link from "next/link";
import Image from "@/components/ArtworkImage";
import Atmosphere from "@/components/Atmosphere";
import MarketNav from "@/components/MarketNav";
import { useCatalogPage } from "@/hooks/useCatalogPage";

type Collection = { id: string; title: string; imageUrl: string | null; contractAddress: string | null; nftKind: string | null; status: string | null; mintedCount: number | null; maxSupply: number | null };
export default function TradingPage() {
  const catalog = useCatalogPage<Collection>("NFT");
  const collections = (catalog.data || []).filter((item) => item.contractAddress && item.nftKind !== "SOULBOUND");
  return <main className="gallery-page min-h-screen"><Atmosphere /><MarketNav /><div className="mx-auto max-w-7xl px-5 py-12 sm:px-10">
    <p className="text-xs uppercase tracking-widest text-[#b55fbe]">Artic secondary market</p><h1 className="mt-3 text-4xl">Trade NFTs</h1>
    <p className="mt-4 max-w-2xl text-sm leading-7 text-[var(--muted-text)]">Buy listed NFTs, make offers, or set your own asking price for NFTs in your wallet. A collection opens for trading when its mint sells out or the creator ends minting early. Each collection page checks its live on-chain trading status.</p>
    <Link href="/my-nfts" className="mt-5 inline-block text-sm font-semibold text-[#b55fbe]">My NFTs · list NFTs and review offers →</Link>
    {catalog.isPending ? <p role="status" className="mt-8">Loading collections…</p> : catalog.isError ? <p role="alert" className="mt-8 text-sm">Collections could not be loaded. <button className="underline" onClick={() => void catalog.refetch()}>Retry</button></p> : <>
      {!collections.length && <p className="mt-8 text-sm text-[var(--muted-text)]">No transferable, deployed collections on this catalog page. Check the next page or explore new NFT drops.</p>}
      <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{collections.map((item) => <Link key={item.id} href={`/nfts/${item.id}#trading`} className="gallery-card overflow-hidden"><div className="relative aspect-square bg-[var(--chip-bg)]">{item.imageUrl && <Image src={item.imageUrl} alt={item.title} fill unoptimized sizes="320px" className="object-cover" />}</div><div className="space-y-3 p-5"><h2 className="font-semibold">{item.title}</h2><p className="text-xs text-[var(--muted-text)]">{item.status === "CLOSED" || item.status === "MINTED_OUT" ? "Mint ended" : "View live mint / trading status"}</p><p className="text-xs font-semibold text-[#b55fbe]">Listings, offers &amp; recent sales →</p></div></Link>)}</div>
      <div className="mt-8 flex items-center gap-4 text-xs"><button disabled={!catalog.hasPrevious || catalog.isFetching} className="underline disabled:opacity-40" onClick={catalog.previous}>Previous collections</button><span>Page {catalog.page}</span><button disabled={!catalog.hasNext || catalog.isFetching} className="underline disabled:opacity-40" onClick={catalog.next}>Next collections</button></div>
    </>}
  </div></main>;
}
