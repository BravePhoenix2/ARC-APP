"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, Clock3, Gavel, Gift, Plus, ShieldCheck, Users, X } from "lucide-react";
import Link from "next/link";
import { isAddress, zeroAddress, type Address } from "viem";
import Atmosphere from "@/components/Atmosphere";
import MarketNav from "@/components/MarketNav";
import ReviewerOnly from "@/components/ReviewerOnly";
import TransactionStatus from "@/components/TransactionStatus";
import AssetAuctionMarket from "@/components/AssetAuctionMarket";
import PlatformFeeBreakdown from "@/components/PlatformFeeBreakdown";
import { usePlatformFees } from "@/hooks/usePlatformFees";
import { useProtocolTransaction } from "@/hooks/useProtocolTransaction";
import { arcChain } from "@/lib/arcConfig";
import { auctionAbi, collectionAbi, displayUsdc, minimumUsdcBid, protocol, usdcAmount } from "@/lib/protocol";

type Auction = { id: bigint; seller: Address; nft: Address; tokenId: bigint; reserve: bigint; bidder: Address; bid: bigint; ends: number; settled: boolean; claimed: boolean };
type Round = { id: bigint; sponsor: Address; closes: number; max: number; count: number; pool: bigint; share: bigint; settled: boolean; joined: boolean; claimed: boolean };
const input = "w-full min-w-0 rounded-xl border border-[var(--border-soft)] bg-[var(--chip-bg)] px-4 py-3 text-sm outline-none focus:border-[#b55fbe]";
const button = "inline-flex items-center justify-center gap-2 rounded-full border border-[var(--border-soft)] px-4 py-2.5 text-xs font-semibold transition hover:bg-[var(--chip-bg)] disabled:cursor-not-allowed disabled:opacity-40";
const primary = "gallery-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40";
const minimumBid = (a: Auction) => minimumUsdcBid(a.bid, a.reserve);
const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
function enteredUsdc(value: string | undefined): bigint | undefined {
  try { return value ? usdcAmount(value) : undefined; } catch { return undefined; }
}

function Countdown({ ends, now }: { ends: number; now: number }) {
  const left = Math.max(0, ends - now);
  return <span className="inline-flex items-center gap-1.5 font-mono text-xs"><Clock3 size={13} />{left === 0 ? "Waiting ended" : `${Math.floor(left / 86400)}d ${Math.floor(left % 86400 / 3600)}h ${Math.floor(left % 3600 / 60)}m ${left % 60}s`}</span>;
}

export default function AuctionsPage() {
  const tx = useProtocolTransaction();
  const [tab, setTab] = useState<"auctions" | "rewards">("auctions");
  const [form, setForm] = useState<"auction" | "reward" | null>(null);
  const [now, setNow] = useState(0);
  const [bidValues, setBidValues] = useState<Record<string, string>>({});
  const [limit, setLimit] = useState(24);
  const [reserveValue, setReserveValue] = useState("");
  const [legacyOpen, setLegacyOpen] = useState(false);
  const auctionHouses = [protocol.auctions, ...(protocol.legacyAuctions ?? [])].filter((value, index, values): value is Address => !!value && values.findIndex((entry) => entry?.toLowerCase() === value.toLowerCase()) === index);
  const [address, setAddress] = useState<Address | null>(protocol.auctions || auctionHouses[0] || null);
  const ready = Boolean(address && protocol.isTestnet);
  const fees = usePlatformFees(tx.client, address);
  useEffect(() => { setNow(Math.floor(Date.now() / 1000)); const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(timer); }, []);
  const market = useQuery({
    queryKey: ["auction-house", address, tx.address?.toLowerCase(), limit], enabled: ready && legacyOpen && !!tx.client,
    refetchInterval: 12_000,
    queryFn: async () => {
      const client = tx.client!;
      if (!(await client.getCode({ address: address! }))) throw new Error("The auction contract is not available on Arc Testnet.");
      const [nextAuction, nextRound, eligible, balance] = await Promise.all([
        client.readContract({ address: address!, abi: auctionAbi, functionName: "nextAuctionId" }),
        client.readContract({ address: address!, abi: auctionAbi, functionName: "nextRewardRoundId" }),
        tx.address ? client.readContract({ address: address!, abi: auctionAbi, functionName: "isRewardEligible", args: [tx.address] }) : false,
        tx.address ? client.readContract({ address: address!, abi: auctionAbi, functionName: "pendingReturns", args: [tx.address] }) : BigInt(0),
      ]);
      const ids = (next: bigint) => Array.from({ length: Math.min(Number(next - BigInt(1)), limit) }, (_, index) => next - BigInt(index + 1));
      const [auctions, rounds] = await Promise.all([
        Promise.all(ids(nextAuction).map(async (id): Promise<Auction> => {
          const a = await client.readContract({ address: address!, abi: auctionAbi, functionName: "auctions", args: [id] });
          return { id, seller: a[0], nft: a[1], tokenId: a[2], reserve: a[3], bidder: a[4], bid: a[5], ends: Number(a[6]), settled: a[7], claimed: a[8] };
        })),
        Promise.all(ids(nextRound).map(async (id): Promise<Round> => {
          const [r, joined, claimed] = await Promise.all([
            client.readContract({ address: address!, abi: auctionAbi, functionName: "rewardRounds", args: [id] }),
            tx.address ? client.readContract({ address: address!, abi: auctionAbi, functionName: "hasJoinedReward", args: [id, tx.address] }) : false,
            tx.address ? client.readContract({ address: address!, abi: auctionAbi, functionName: "rewardClaimed", args: [id, tx.address] }) : false,
          ]);
          return { id, sponsor: r[0], closes: Number(r[1]), max: r[2], count: r[3], pool: r[4], share: r[5], settled: r[6], joined, claimed };
        })),
      ]);
      return { auctions: auctions.filter((auction) => auction.nft !== zeroAddress), rounds, eligible, balance, auctionCount: Number(nextAuction - BigInt(1)), roundCount: Number(nextRound - BigInt(1)) };
    },
  });
  const refresh = async () => { await market.refetch(); await tx.refetchBalance(); };
  const walletMatches = (value: string) => value.toLowerCase() === tx.address?.toLowerCase();
  const canAct = ready && tx.isConnected && !tx.isWrongNetwork && !tx.pending;

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void tx.run(async (write) => {
      const end = Math.floor(new Date(String(fields.get("ends"))).getTime() / 1000);
      if (!Number.isFinite(end) || end <= Date.now() / 1000 + 60 || end > Date.now() / 1000 + 30 * 86400) throw new Error("Choose an end time between one minute and 30 days from now.");
      if (form === "reward") {
        const max = Number(fields.get("max"));
        if (!Number.isInteger(max) || max < 1 || max > 10_000) throw new Error("Choose between 1 and 10,000 participant places.");
        return write({ address: address!, abi: auctionAbi, functionName: "createRewardRound", args: [BigInt(end), max], value: usdcAmount(String(fields.get("pool"))), chainId: arcChain.id });
      }
      if (!fees.data || fees.isError) throw new Error("Wait for the platform fee check before creating an auction.");
      const nft = String(fields.get("nft")); const token = String(fields.get("token"));
      if (!isAddress(nft) || !/^\d+$/.test(token)) throw new Error("Enter a valid NFT contract and whole token ID.");
      const isLocked = await tx.client!.readContract({ address: nft, abi: collectionAbi, functionName: "locked", args: [BigInt(token)] }).catch(() => false);
      if (isLocked) throw new Error("Soulbound NFTs cannot be transferred or auctioned.");
      const owner = await tx.client!.readContract({ address: nft, abi: collectionAbi, functionName: "ownerOf", args: [BigInt(token)] });
      if (!walletMatches(owner)) throw new Error("Only the wallet that owns this NFT can auction it.");
      // A dedicated approval transaction is shown first; the auction itself
      // is a second wallet confirmation, after approval has confirmed.
      const approval = await write({ address: nft, abi: collectionAbi, functionName: "approve", args: [address!, BigInt(token)], chainId: arcChain.id });
      const receipt = await tx.client!.waitForTransactionReceipt({ hash: approval });
      if (receipt.status !== "success") throw new Error("NFT approval failed. The auction was not created.");
      return write({ address: address!, abi: auctionAbi, functionName: "createAuction", args: [nft, BigInt(token), usdcAmount(String(fields.get("reserve"))), BigInt(end)], chainId: arcChain.id });
    }, async () => { setForm(null); await refresh(); });
  }

  return <main className="gallery-page min-h-screen"><Atmosphere /><MarketNav /><div className="relative mx-auto max-w-7xl px-4 pb-20 pt-10 sm:px-8 sm:pt-16">
    <AssetAuctionMarket />
    <details onToggle={(event) => setLegacyOpen(event.currentTarget.open)} className="mt-12 rounded-[2rem] border border-[var(--border-soft)] bg-[var(--glass-bg)] p-5 sm:p-8">
    <summary className="cursor-pointer text-xl font-semibold">NFT auctions & community rewards</summary>
    <section className="mt-6"><h2 className="text-2xl">Transferable NFTs and collector rewards.</h2><p className="mt-3 text-sm leading-7 text-[var(--muted-text)]">Auction an NFT held in your wallet, or join a funded community reward round. NFT ownership transfers on-chain after the winning bid settles.</p><div className="mt-5 flex flex-wrap gap-3"><button className={primary} onClick={() => { setTab("rewards"); setForm("reward"); }}><Gift size={16} />Fund a reward round</button><button className={button} onClick={() => { setTab("auctions"); setForm("auction"); }}><Plus size={15} />Create an NFT auction</button></div></section>

    {auctionHouses.length > 1 && <section className="mt-6 rounded-2xl border border-[var(--border-soft)] p-4"><label className="block text-xs font-semibold" htmlFor="auction-house">Auction contract</label><select id="auction-house" className={`${input} mt-2`} value={address || ""} disabled={tx.pending} onChange={(event) => { setAddress(event.target.value as Address); setBidValues({}); setReserveValue(""); setForm(null); tx.setError(""); }}>{auctionHouses.map((house) => <option key={house} value={house}>{house.toLowerCase() === protocol.auctions?.toLowerCase() ? "Current auction house" : "Previous auction house"} · {short(house)}</option>)}</select><p className="mt-2 text-xs leading-6 text-[var(--muted-text)]">Previous contracts retain their original fee rules. Select the contract that holds your NFT, refunds, proceeds, or reward claims.</p></section>}
    {!ready && <div className="mt-6 rounded-2xl border border-[#b55fbe]/25 bg-[#b55fbe]/5 p-5"><p className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={17} />Auctions and rewards are coming soon</p><p className="mt-2 text-xs leading-6 text-[var(--muted-text)]">Auctions and reward rounds are not available yet. Explore NFT collections while we get everything ready.</p><ReviewerOnly><Link href="/settings/protocol" className="mt-3 inline-flex items-center gap-2 text-xs font-semibold text-[#b55fbe]">Open testnet setup <ArrowUpRight size={13} /></Link></ReviewerOnly></div>}
    {tx.isWrongNetwork && <button className={`${button} mt-5`} onClick={() => void tx.switchToArc()}>Switch to Arc Testnet</button>}
    <div className="mt-5"><TransactionStatus pending={tx.pending} error={tx.error} hash={tx.hash} phase={tx.phase} unresolved={tx.unresolved} onCheck={tx.checkStatus} onClearCancelled={tx.clearCancelledRequest} /></div>
    {!!market.data?.balance && <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4"><p className="text-sm">{displayUsdc(market.data.balance)} USDC available from refunds, proceeds, or unused rewards.</p><button disabled={!canAct} className={button} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "withdraw", args: [tx.address!], chainId: arcChain.id }), refresh)}><ArrowDownLeft size={15} />Withdraw USDC</button></div>}

    {form && <section className="gallery-card mt-7 p-5 sm:p-7"><div className="flex items-center justify-between gap-3"><h2 className="text-xl">{form === "reward" ? "Create a community reward round" : "Put your NFT up for auction"}</h2><button aria-label="Close creation form" disabled={tx.pending} onClick={() => setForm(null)} className={button}><X size={16} /></button></div><p className="mt-3 text-xs leading-6 text-[var(--muted-text)]">{form === "reward" ? "Fund the pool now. The first eligible wallets to join share it equally after the deadline. Eligibility requires a previous mint or art purchase on the configured Artic contracts. One place per wallet; this does not prove one place per person." : "Only transferable ERC-721 NFTs are supported by this auction. Editions and soulbound tokens cannot be auctioned here. You will approve the NFT and then confirm its escrow in two wallet transactions."}</p>{form === "auction" && <PlatformFeeBreakdown terms={fees.data} gross={enteredUsdc(reserveValue)} totalLabel="Reserve sale payment" auction isError={fees.isError} onRetry={() => void fees.refetch()} />}<form onSubmit={create} className="mt-5 grid gap-4 sm:grid-cols-2"><fieldset disabled={tx.pending} className="contents">{form === "reward" ? <><label className="space-y-2 text-xs font-semibold">Reward pool (USDC)<input className={input} name="pool" inputMode="decimal" type="number" min="0.000001" max="1000000" step="0.000001" required placeholder="100" /></label><label className="space-y-2 text-xs font-semibold">First eligible wallets<input className={input} name="max" type="number" min="1" max="10000" step="1" required defaultValue="50" /></label></> : <><label className="space-y-2 text-xs font-semibold">NFT contract<input className={input} name="nft" required placeholder="0x…" /></label><label className="space-y-2 text-xs font-semibold">Token ID<input className={input} name="token" type="number" min="0" step="1" required placeholder="1" /></label><label className="space-y-2 text-xs font-semibold">Reserve price (USDC)<input className={input} name="reserve" value={reserveValue} onChange={(event) => setReserveValue(event.target.value)} type="number" min="0.000001" max="1000000" step="0.000001" required placeholder="10" /></label></>}<label className="space-y-2 text-xs font-semibold">{form === "reward" ? "Waiting period ends" : "Bidding ends"}<input className={input} name="ends" type="datetime-local" required /></label><div className="sm:col-span-2"><button className={primary} type="submit" disabled={!canAct || (form === "auction" && (!fees.data || fees.isError))}>{!ready ? "Temporarily unavailable" : !tx.isConnected ? "Connect a wallet to continue" : tx.pending ? "Waiting for confirmation…" : form === "reward" ? "Fund & create round" : "Approve NFT & create auction"}</button></div></fieldset></form></section>}

    <section className="mt-10"><div className="flex flex-wrap items-center justify-between gap-4"><div role="tablist" aria-label="Auction sections" className="inline-flex rounded-full border border-[var(--border-soft)] bg-[var(--glass-bg)] p-1">{([['auctions', 'NFT auctions', Gavel], ['rewards', 'USDC rewards', Gift]] as const).map(([value, label, Icon]) => <button role="tab" aria-selected={tab === value} key={value} onClick={() => setTab(value)} className={`flex items-center gap-2 rounded-full px-4 py-3 text-xs font-semibold ${tab === value ? "bg-[#b55fbe] text-white" : "text-[var(--muted-text)]"}`}><Icon size={15} />{label}</button>)}</div>{tab === "rewards" && <p className="text-xs text-[var(--muted-text)]">{!tx.isConnected ? "Connect your wallet to check eligibility" : market.isError ? "Eligibility check unavailable" : market.isFetching && !market.data ? "Checking eligibility…" : !ready ? "Rewards are not available yet" : market.data?.eligible ? "✓ Your wallet is eligible to join" : "Mint an NFT or buy art to become eligible"}</p>}</div>
      {market.isLoading && ready && <p className="mt-8 text-sm text-[var(--muted-text)]" role="status">Reading Arc Testnet…</p>}{market.isError && <div role="alert" className="mt-6 rounded-xl border border-rose-500/20 p-5"><p className="text-sm">Couldn’t load the on-chain market. Your funds and claims remain in the contracts.</p><button onClick={() => void market.refetch()} className={`${button} mt-3`}>Try again</button></div>}
      {tab === "auctions" ? <div className="mt-6 grid gap-5 md:grid-cols-2 xl:grid-cols-3">{market.data?.auctions.map((a) => { const ended = now > 0 && now >= a.ends; const seller = walletMatches(a.seller); const winner = walletMatches(a.bidder); return <article key={String(a.id)} className="gallery-card flex flex-col p-5"><div className="flex items-start justify-between gap-3"><div className="rounded-2xl bg-[#b55fbe]/10 p-3 text-[#b55fbe]"><Gavel size={25} /></div><span className="rounded-full bg-[var(--chip-bg)] px-3 py-1.5 text-[10px] font-semibold">{a.settled ? "Settled" : ended ? "Ready to settle" : "Bidding open"}</span></div><h2 className="mt-5 text-xl">Token #{String(a.tokenId)}</h2><a href={`${arcChain.blockExplorers?.default.url}/address/${a.nft}`} target="_blank" rel="noreferrer" className="mt-2 text-xs text-[var(--muted-text)] underline">{short(a.nft)} ↗</a><div className="my-5 flex justify-between gap-3 border-y border-[var(--border-soft)] py-4"><div><p className="text-[10px] text-[var(--muted-text)]">{a.bid > BigInt(0) ? "Highest bid" : "Reserve"}</p><p className="mt-1 text-lg font-semibold">{displayUsdc(a.bid || a.reserve)} <span className="text-xs">USDC</span></p></div><Countdown ends={a.ends} now={now} /></div><PlatformFeeBreakdown terms={fees.data} gross={!a.settled && !ended ? enteredUsdc(bidValues[String(a.id)]) ?? minimumBid(a) : a.bid || a.reserve} totalLabel={!a.settled && !ended ? enteredUsdc(bidValues[String(a.id)]) !== undefined ? "Your bid payment" : "Minimum bid payment" : a.bid > BigInt(0) ? "Winning payment" : "Reserve price"} auction isError={fees.isError} onRetry={() => void fees.refetch()} />{!a.settled && !ended && <><label className="text-[11px] font-semibold" htmlFor={`bid-${a.id}`}>Your bid in USDC · minimum {displayUsdc(minimumBid(a))}</label><input id={`bid-${a.id}`} aria-label={`Bid for token ${a.tokenId}`} className={`${input} mt-2`} type="number" min="0.000001" step="0.000001" placeholder={displayUsdc(minimumBid(a))} value={bidValues[String(a.id)] || ""} onChange={(e) => setBidValues({ ...bidValues, [String(a.id)]: e.target.value })} /><button disabled={!canAct || seller || !fees.data || fees.isError} className={`${primary} mt-3`} onClick={() => void tx.run((write) => { if (!fees.data || fees.isError) throw new Error("Wait for the platform fee check before bidding."); const value = usdcAmount(bidValues[String(a.id)] || ""); if (value < minimumBid(a)) throw new Error(`Bid at least ${displayUsdc(minimumBid(a))} USDC. Each increase must be at least 5%.`); return write({ address: address!, abi: auctionAbi, functionName: "bid", args: [a.id], value, chainId: arcChain.id }); }, refresh)}>{seller ? "You own this auction" : "Place bid"}</button>{seller && a.bidder === zeroAddress && <button className={`${button} mt-2`} disabled={!canAct} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "cancelAuction", args: [a.id], chainId: arcChain.id }), refresh)}>Cancel auction</button>}</>}{ended && !a.settled && <button className={primary} disabled={!canAct} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "settle", args: [a.id], chainId: arcChain.id }), refresh)}>Settle auction</button>}{a.settled && !a.claimed && (winner || (seller && a.bidder === zeroAddress)) && <button className={primary} disabled={!canAct} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "claimNFT", args: [a.id, tx.address!], chainId: arcChain.id }), refresh)}>Claim NFT to your wallet</button>}<p className="mt-4 text-[10px] leading-5 text-[var(--muted-text)]">Auction #{String(a.id)} · Seller {short(a.seller)}. Outbid funds are available through Withdraw USDC.</p></article>; })}</div> : <div className="mt-6 grid gap-5 md:grid-cols-2 xl:grid-cols-3">{market.data?.rounds.map((r) => { const ended = now > 0 && now >= r.closes; const full = r.count >= r.max; const share = r.settled ? r.share : r.count ? r.pool / BigInt(r.count) : BigInt(0); return <article key={String(r.id)} className="gallery-card flex flex-col p-5"><div className="flex items-center justify-between"><div className="rounded-2xl bg-[#EF476F]/10 p-3 text-[#EF476F]"><Gift size={25} /></div><span className="rounded-full bg-[var(--chip-bg)] px-3 py-1.5 text-[10px] font-semibold">{r.claimed ? "Reward claimed" : r.settled ? "Claims open" : ended ? "Ready to distribute" : full ? "All places reserved" : "Join the wait"}</span></div><p className="mt-5 text-xs text-[var(--muted-text)]">Fully funded reward pool</p><h2 className="mt-2 text-3xl">{displayUsdc(r.pool)} <span className="text-sm">USDC</span></h2><p className="mt-2 text-[11px] text-[var(--muted-text)]">{r.count ? `${displayUsdc(share)} USDC ${r.settled ? "per participant" : "current estimated share; changes as people join"}` : "Equal shares based on the final participant count"}</p><div className="mt-5 h-1.5 overflow-hidden rounded-full bg-[var(--chip-bg)]"><div className="h-full rounded-full bg-gradient-to-r from-[#b55fbe] to-[#EF476F]" style={{ width: `${r.count / r.max * 100}%` }} /></div><div className="my-4 flex flex-wrap justify-between gap-2 text-xs"><span className="flex items-center gap-1"><Users size={13} />{r.count} / {r.max} places</span><Countdown ends={r.closes} now={now} /></div>{!ended && !r.settled && <button className={primary} disabled={!canAct || r.joined || full || !market.data?.eligible} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "joinRewardRound", args: [r.id], chainId: arcChain.id }), refresh)}>{r.joined ? "Your place is reserved" : full ? "This round is full" : "Reserve my place"}</button>}{ended && !r.settled && <button className={primary} disabled={!canAct} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "settleRewardRound", args: [r.id], chainId: arcChain.id }), refresh)}>Finalize equal shares</button>}{r.settled && r.joined && !r.claimed && <button className={primary} disabled={!canAct} onClick={() => void tx.run((write) => write({ address: address!, abi: auctionAbi, functionName: "claimReward", args: [r.id, tx.address!], chainId: arcChain.id }), refresh)}>Claim {displayUsdc(r.share)} USDC</button>}<p className="mt-4 text-[10px] leading-5 text-[var(--muted-text)]">Round #{String(r.id)} · Sponsor {short(r.sponsor)}. Claims open after the timer and an on-chain finalization. No one is paid automatically.</p></article>; })}</div>}
      {(!ready || (market.data && (tab === "auctions" ? !market.data.auctions.length : !market.data.rounds.length))) && <div className="mt-6 rounded-3xl border border-dashed border-[var(--border-soft)] bg-[var(--glass-bg)] px-5 py-12 text-center">{tab === "auctions" ? <Gavel size={32} className="mx-auto text-[#b55fbe]" /> : <Gift size={32} className="mx-auto text-[#b55fbe]" />}<h2 className="mt-4 text-xl">{tab === "auctions" ? "The next great collection starts here" : "Give your collectors something back"}</h2><p className="mx-auto mt-3 max-w-md text-sm leading-7 text-[var(--muted-text)]">{tab === "auctions" ? "No auctions are live yet. Explore NFT collections or create an auction for a transferable NFT you own." : "No reward rounds are live yet. A sponsor can fund a pool and reserve places for the first eligible collectors to join."}</p><Link href="/nfts" className={`${button} mt-5`}>Explore NFTs <ArrowUpRight size={14} /></Link></div>}
      {market.data && (tab === "auctions" ? market.data.auctionCount : market.data.roundCount) > limit && <button className={`${button} mt-6`} onClick={() => setLimit(limit + 24)}>Load earlier {tab === "auctions" ? "auctions" : "reward rounds"}</button>}
    </section>
    <section className="mt-10 grid gap-4 border-t border-[var(--border-soft)] pt-8 sm:grid-cols-3">{[{ title: "Collect first", text: "Mint through the Artic studio factory or buy art through its art checkout. Only activity on these configured contracts can establish reward eligibility.", Icon: ShieldCheck }, { title: "Join early", text: "The first eligible wallets reserve the available places before the deadline. No randomness, bidding requirement, or paid entry.", Icon: Users }, { title: "Claim your share", text: "After the deadline, anyone can finalize the round. Each participant claims one equal share; unused rounding dust returns to the sponsor.", Icon: Gift }].map(({ title, text, Icon }) => <div key={title} className="p-3"><Icon size={20} className="text-[#b55fbe]" /><h2 className="mt-3 text-sm font-semibold">{title}</h2><p className="mt-2 text-xs leading-6 text-[var(--muted-text)]">{text}</p></div>)}</section>
    </details>
  </div></main>;
}
