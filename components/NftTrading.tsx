"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { zeroAddress, type Address } from "viem";
import { useProtocolTransaction } from "@/hooks/useProtocolTransaction";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { usePlatformFees } from "@/hooks/usePlatformFees";
import { arcChain } from "@/lib/arcConfig";
import { displayUsdc, usdcAmount } from "@/lib/protocol";
import { collectionNftMarket, loadNftTrading, nftMarketAbi, ownedTradingTokens, tradingTokenAbi } from "@/lib/nftTrading";
import PlatformFeeBreakdown from "@/components/PlatformFeeBreakdown";
import TransactionStatus from "@/components/TransactionStatus";

const button = "gallery-button px-4 py-3 text-xs font-semibold text-white disabled:opacity-40";
const input = "mt-2 block w-full rounded-xl border border-[var(--border-soft)] bg-[var(--chip-bg)] px-3 py-2 text-sm";
const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;

export default function NftTrading({ nft, registry, kind, mintPrice }: { nft: Address; registry: Address; kind: string; mintPrice: number }) {
  const tx = useProtocolTransaction();
  const account = useArtiqAccount();
  const [page, setPage] = useState(0);
  const [ownershipPage, setOwnershipPage] = useState(0);
  const [mode, setMode] = useState<"listing" | "offer">("listing");
  const [tokenId, setTokenId] = useState("1");
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState("");
  const [expiry, setExpiry] = useState("168");
  const [editing, setEditing] = useState<{ id: bigint; price: string } | null>(null);
  const edition = kind === "EDITION";
  const transferable = kind !== "SOULBOUND";
  const selectedId = /^\d{1,7}$/.test(tokenId) && BigInt(tokenId) > BigInt(0) ? BigInt(tokenId) : null;
  const market = useQuery({ queryKey: ["nft-market", registry], enabled: !!tx.client && transferable, retry: 1, queryFn: () => collectionNftMarket(tx.client!, registry) });
  const address = market.data;
  const book = useQuery({ queryKey: ["nft-trading", nft, address, tx.address, page], enabled: !!tx.client && !!address && transferable, refetchInterval: 12_000,
    queryFn: () => loadNftTrading(tx.client!, address!, nft, tx.address, page),
  });
  const fees = usePlatformFees(tx.client, address ?? null);
  const owned = useQuery({ queryKey: ["trading-owned-tokens", nft, tx.address, ownershipPage], enabled: !!tx.client && !!tx.address && transferable && book.data?.open === true, refetchInterval: 12_000,
    queryFn: () => ownedTradingTokens(tx.client!, nft, tx.address!, edition, ownershipPage),
  });
  const token = useQuery({ queryKey: ["trading-token", nft, address, selectedId?.toString(), tx.address], enabled: !!tx.client && !!address && selectedId !== null && transferable, refetchInterval: 12_000,
    queryFn: async () => {
      const owner = edition ? null : await tx.client!.readContract({ address: nft, abi: tradingTokenAbi, functionName: "ownerOf", args: [selectedId!] });
      const balance = !tx.address ? BigInt(0) : edition ? await tx.client!.readContract({ address: nft, abi: tradingTokenAbi, functionName: "balanceOf", args: [tx.address, selectedId!] }) : owner?.toLowerCase() === tx.address.toLowerCase() ? BigInt(1) : BigInt(0);
      const all = tx.address ? await tx.client!.readContract({ address: nft, abi: tradingTokenAbi, functionName: "isApprovedForAll", args: [tx.address, address!] }) : false;
      const approved = all || (!edition && await tx.client!.readContract({ address: nft, abi: tradingTokenAbi, functionName: "getApproved", args: [selectedId!] }) === address);
      return { owner, balance, approved };
    },
  });
  const refresh = async () => { await Promise.all([book.refetch(), token.refetch(), ...(tx.address ? [owned.refetch()] : []), tx.refetchBalance()]); };
  function connected() {
    if (!account.authenticated) { account.login(); return false; }
    if (!tx.isConnected || !account.walletAddress) { account.connectWallet(); return false; }
    return true;
  }
  async function approve() {
    if (!connected() || !address || selectedId === null) return;
    await tx.run((write) => edition
      ? write({ address: nft, abi: tradingTokenAbi, functionName: "setApprovalForAll", args: [address, true], chainId: arcChain.id })
      : write({ address: nft, abi: tradingTokenAbi, functionName: "approve", args: [address, selectedId], chainId: arcChain.id }), refresh);
  }
  function order(event: FormEvent) {
    event.preventDefault();
    if (!connected() || !address) return;
    if (mode === "listing" && !token.data?.approved) { void approve(); return; }
    void tx.run(async (write) => {
      if (selectedId === null) throw new Error("Choose a valid token ID.");
      if (!/^\d{1,7}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > 1_000_000 || (!edition && quantity !== "1")) throw new Error("Choose a valid NFT quantity.");
      const amount = BigInt(quantity);
      const unitPrice = usdcAmount(price);
      if (mode === "listing") {
        if (!token.data || token.data.balance < amount) throw new Error("Your wallet does not hold this quantity of the selected NFT.");
        return write({ address, abi: nftMarketAbi, functionName: "listNft", args: [nft, selectedId, amount, unitPrice], chainId: arcChain.id });
      }
      if (!/^\d+$/.test(expiry) || Number(expiry) < 1 || Number(expiry) > 720) throw new Error("Offers must expire in 1 to 720 hours.");
      const block = await tx.client!.getBlock();
      return write({ address, abi: nftMarketAbi, functionName: "makeOffer", args: [nft, selectedId, amount, unitPrice, block.timestamp + BigInt(expiry) * BigInt(3600)], value: unitPrice * amount, chainId: arcChain.id });
    }, refresh);
  }
  function accept(id: bigint, wantedToken: bigint, amount: bigint) {
    if (!connected() || !address) return;
    if (selectedId !== wantedToken) { setTokenId(wantedToken.toString()); return; }
    if (!token.data?.approved) { void approve(); return; }
    if (token.data.balance < amount) { tx.setError("Select a token held by your wallet before accepting an offer."); return; }
    void tx.run((write) => write({ address, abi: nftMarketAbi, functionName: "acceptOffer", args: [id], chainId: arcChain.id }), refresh);
  }
  let gross: bigint | undefined;
  try { if (/^\d{1,7}$/.test(quantity) && Number(quantity) > 0) gross = usdcAmount(price) * BigInt(quantity); } catch { /* A price draft is incomplete until valid. */ }
  const state = book.data;
  const own = (wallet: string) => wallet.toLowerCase() === account.walletAddress?.toLowerCase();
  const rows = state ? [...state.listings, ...state.ownListings.filter((row) => !state.listings.some((live) => live.id === row.id))] : [];
  if (!transferable) return <section id="trading" className="gallery-card mt-10 p-6"><h2 className="text-2xl">NFT trading</h2><p className="mt-3 text-sm text-[var(--muted-text)]">This is a soulbound collection. Its tokens cannot be listed, sold or transferred.</p></section>;
  return <section id="trading" aria-label="NFT trading" className="gallery-card mt-10 space-y-6 p-6 sm:p-8">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-2xl">Live NFT trading</h2><button type="button" className="text-xs font-semibold underline" disabled={book.isFetching || market.isFetching} onClick={() => { void market.refetch(); if (address) void refresh(); }}>Refresh trading</button></div>
    <p className="text-sm leading-7 text-[var(--muted-text)]">After minting ends, holders choose their asking price and buyers make offers in test USDC. Prices move when holders change listings or sales complete. The original mint price stays in the collection history.</p>
    {market.isError || book.isError ? <p role="alert" className="text-sm text-rose-500">Trading could not be loaded. Refresh to retry.</p> : market.isPending ? <p role="status" className="text-sm">Checking NFT trading…</p> : !address ? <p className="text-sm text-[var(--muted-text)]">This collection uses an earlier setup without an NFT trading market. New collections can enable trading controls before creation.</p> : !state ? <p role="status" className="text-sm">Loading listings and offers…</p> : <>
      <div className="grid grid-cols-2 gap-4 rounded-2xl bg-[var(--chip-bg)] p-4 sm:grid-cols-4">{[["Original public mint", `${mintPrice} USDC`], ["Lowest ask on this page", state.lowestAsk === null ? "No active asks" : `${displayUsdc(state.lowestAsk)} USDC`], ["Last sale per NFT", state.sales[0] ? `${displayUsdc(state.sales[0].unitPrice)} USDC` : "No sales yet"], ["Total resale volume", `${displayUsdc(state.volume)} USDC`]].map(([label, value]) => <div key={label}><p className="text-[10px] text-[var(--muted-text)]">{label}</p><p className="mt-2 text-sm font-semibold">{value}</p></div>)}</div>
      {!state.open ? <p role="status" className="rounded-xl border border-[var(--border-soft)] p-4 text-sm leading-7">Trading opens when the collection sells out or its creator chooses End mint &amp; open trading. Remaining supply does not need to sell out first.</p> : <>
        <p role="status" className="text-sm font-semibold text-emerald-500">Mint ended · trading is open</p>
        <div className="grid gap-6 lg:grid-cols-2">
          <form aria-label="List NFT or make offer" onSubmit={order} className="space-y-4 rounded-2xl border border-[var(--border-soft)] p-5">
            <div className="flex gap-3">{([['listing', 'List your NFT'], ['offer', 'Make an offer']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} className="rounded-full border border-[var(--border-soft)] px-4 py-2 text-xs font-semibold aria-pressed:border-[#b55fbe] aria-pressed:text-[#b55fbe]" onClick={() => setMode(value)}>{label}</button>)}</div>
            {mode === "listing" && tx.address && <div className="space-y-3 rounded-xl bg-[var(--chip-bg)] p-3 text-xs">
              <p className="font-semibold">Select an NFT from your wallet</p>
              {owned.isError ? <button type="button" className="underline" onClick={() => void owned.refetch()}>Ownership could not be checked. Retry.</button> : owned.isPending ? <p role="status">Checking your NFTs…</p> : owned.data && <>
                <div className="flex flex-wrap gap-2">{owned.data.ids.map((id) => <button key={id.toString()} type="button" aria-pressed={selectedId === id} className="rounded-full border border-[var(--border-soft)] px-3 py-2 aria-pressed:border-[#b55fbe]" onClick={() => setTokenId(id.toString())}>Token #{id.toString()}</button>)}</div>
                {!owned.data.ids.length && <p className="text-[var(--muted-text)]">No NFTs held in this token range. Check another range or enter an owned token ID below.</p>}
                {(ownershipPage > 0 || owned.data.hasMore) && <div className="flex flex-wrap items-center gap-3"><span>Token IDs {owned.data.start.toString()}–{owned.data.end.toString()}</span><button type="button" disabled={ownershipPage === 0 || owned.isFetching} className="underline disabled:opacity-40" onClick={() => setOwnershipPage((value) => value - 1)}>Previous token range</button><button type="button" disabled={!owned.data.hasMore || owned.isFetching} className="underline disabled:opacity-40" onClick={() => setOwnershipPage((value) => value + 1)}>Next token range</button></div>}
              </>}
            </div>}
            <label className="block text-xs font-semibold">Token ID<input aria-label="Trading token ID" className={input} type="number" min="1" step="1" max={edition ? "1" : "1000000"} required value={tokenId} onChange={(event) => setTokenId(event.target.value)} /></label>
            {account.walletAddress && <p className="text-xs text-[var(--muted-text)]">{token.isError ? "This token could not be checked. Confirm its ID and refresh." : token.data ? `You hold ${token.data.balance} of this token.` : "Checking token ownership…"}</p>}
            {edition && <label className="block text-xs font-semibold">Quantity<input aria-label="Trading quantity" className={input} type="number" min="1" max="1000000" step="1" required value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>}
            <label className="block text-xs font-semibold">{mode === "listing" ? "Asking price" : "Offer price"} per NFT in USDC<input aria-label="Resale price in USDC" className={input} type="number" min="0.000001" max="1000000" step="0.000001" required value={price} onChange={(event) => setPrice(event.target.value)} /></label>
            {mode === "offer" && <><label className="block text-xs font-semibold">Offer expires in hours<input aria-label="Offer expiry in hours" className={input} type="number" min="1" max="720" step="1" required value={expiry} onChange={(event) => setExpiry(event.target.value)} /></label><p className="text-xs leading-6 text-[var(--muted-text)]">The offer amount is held on-chain until a holder accepts it or you cancel it. Cancelling or reclaiming an expired offer credits a withdrawal balance.</p></>}
            <PlatformFeeBreakdown terms={fees.data} gross={gross} proceedsLabel="Seller proceeds before royalties" isError={fees.isError} onRetry={() => void fees.refetch()} />
            <p className="text-[11px] leading-6 text-[var(--muted-text)]">Creator royalties, when advertised by the collection, are also deducted from seller proceeds. Approving an NFT permits this market to transfer it when it sells.</p>
            <button className={button} disabled={tx.pending || fees.isError || !fees.data || (mode === "listing" && !!account.walletAddress && (!token.data || token.data.balance === BigInt(0)))}>{!account.authenticated ? "Sign in to trade" : !account.walletAddress || !tx.isConnected ? "Connect wallet to trade" : mode === "offer" ? "Fund offer in test USDC" : !token.data?.approved ? "Approve NFT for sale" : "List NFT for sale"}</button>
          </form>
          <div className="space-y-4"><h3 className="text-lg">Listings</h3>{!rows.length && <p className="text-sm text-[var(--muted-text)]">No active listings on this page. Holders can set the first asking price.</p>}{rows.map((row) => <article key={row.id.toString()} className="space-y-3 rounded-xl border border-[var(--border-soft)] p-4">
            <p className="text-sm font-semibold">Token #{row.tokenId.toString()} · {displayUsdc(row.unitPrice)} USDC each</p><p className="text-xs text-[var(--muted-text)]">{row.quantity.toString()} NFT · Seller {short(row.seller)} · Total {displayUsdc(row.quantity * row.unitPrice)} USDC</p>
            {own(row.seller) ? <div className="flex flex-wrap gap-3"><button type="button" disabled={tx.pending} className="text-xs underline" onClick={() => { setEditing({ id: row.id, price: displayUsdc(row.unitPrice).replaceAll(",", "") }); }}>Change asking price</button><button type="button" disabled={tx.pending} className="text-xs underline" onClick={() => void tx.run((write) => write({ address, abi: nftMarketAbi, functionName: "cancelListing", args: [row.id], chainId: arcChain.id }), refresh)}>Cancel listing</button></div> : <button type="button" className={button} disabled={tx.pending} onClick={() => { if (connected()) void tx.run((write) => write({ address, abi: nftMarketAbi, functionName: "buyNft", args: [row.id], value: row.unitPrice * row.quantity, chainId: arcChain.id }), refresh); }}>Buy NFT</button>}
          </article>)}</div>
        </div>
        {editing && <form aria-label="Change asking price" className="space-y-3 rounded-xl border border-[var(--border-soft)] p-4" onSubmit={(event) => { event.preventDefault(); void tx.run(async (write) => write({ address, abi: nftMarketAbi, functionName: "updateListing", args: [editing.id, usdcAmount(editing.price)], chainId: arcChain.id }), async () => { setEditing(null); await refresh(); }); }}><label className="block text-xs font-semibold">New asking price in USDC<input className={input} type="number" required min="0.000001" max="1000000" step="0.000001" value={editing.price} onChange={(event) => setEditing({ ...editing, price: event.target.value })} /></label><button className={button} disabled={tx.pending}>Save asking price</button><button type="button" className="ml-3 text-xs underline" onClick={() => setEditing(null)}>Cancel</button></form>}
        <div className="space-y-4"><h3 className="text-lg">Offers</h3>{!state.offers.length && <p className="text-sm text-[var(--muted-text)]">No active offers on this page.</p>}{state.offers.map((offer) => <article key={offer.id.toString()} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-soft)] p-4"><div><p className="text-sm font-semibold">Token #{offer.tokenId.toString()} · {displayUsdc(offer.unitPrice)} USDC each</p><p className="mt-2 text-xs text-[var(--muted-text)]">{offer.quantity.toString()} NFT · Buyer {short(offer.buyer)} · Expires {new Date(Number(offer.expiresAt) * 1000).toLocaleString()}</p></div>{own(offer.buyer) ? <button type="button" className="text-xs underline" disabled={tx.pending} onClick={() => void tx.run((write) => write({ address, abi: nftMarketAbi, functionName: "cancelOffer", args: [offer.id], chainId: arcChain.id }), refresh)}>Cancel offer &amp; reclaim funds</button> : <button type="button" className={button} disabled={tx.pending || (selectedId === offer.tokenId && !!account.walletAddress && (!token.data || token.data.balance < offer.quantity))} onClick={() => accept(offer.id, offer.tokenId, offer.quantity)}>{selectedId !== offer.tokenId ? "Select this token" : !token.data?.approved ? "Approve to accept offer" : "Accept offer"}</button>}</article>)}</div>
        {!!state.refundableOffers.length && <div className="space-y-3"><h3 className="text-sm font-semibold">Your expired offers</h3>{state.refundableOffers.map((offer) => <button key={offer.id.toString()} type="button" className="block text-xs underline" disabled={tx.pending} onClick={() => void tx.run((write) => write({ address, abi: nftMarketAbi, functionName: "cancelOffer", args: [offer.id], chainId: arcChain.id }), refresh)}>Reclaim {displayUsdc(offer.quantity * offer.unitPrice)} USDC from expired offer #{offer.id.toString()}</button>)}</div>}
        {(page > 0 || state.hasOlder) && <div className="flex gap-4 text-xs"><button type="button" disabled={page === 0 || book.isFetching} className="underline disabled:opacity-40" onClick={() => setPage((value) => value - 1)}>Newer listings &amp; offers</button><button type="button" disabled={!state.hasOlder || book.isFetching} className="underline disabled:opacity-40" onClick={() => setPage((value) => value + 1)}>Older listings &amp; offers</button></div>}
      </>}
      {state.credit > BigInt(0) && <button type="button" className={button} disabled={tx.pending || !tx.address} onClick={() => void tx.run((write) => write({ address, abi: nftMarketAbi, functionName: "withdraw", args: [tx.address || zeroAddress], chainId: arcChain.id }), refresh)}>Withdraw {displayUsdc(state.credit)} USDC sale proceeds / refunds</button>}
      {!!state.sales.length && <div className="space-y-3"><h3 className="text-lg">Recent sales</h3>{state.sales.map((sale, index) => <p key={`${sale.soldAt}:${index}`} className="text-xs text-[var(--muted-text)]">Token #{sale.tokenId.toString()} · {sale.quantity.toString()} sold for {displayUsdc(sale.unitPrice)} USDC each · {new Date(Number(sale.soldAt) * 1000).toLocaleString()}</p>)}</div>}
    </>}
    {tx.isWrongNetwork && <button type="button" className={button} onClick={() => void tx.switchToArc()}>Switch to Arc Testnet</button>}
    <TransactionStatus pending={tx.pending} error={tx.error} hash={tx.hash} phase={tx.phase} unresolved={tx.unresolved} onCheck={tx.checkStatus} onClearCancelled={tx.clearCancelledRequest} />
  </section>;
}
