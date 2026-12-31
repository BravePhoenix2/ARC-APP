"use client";
import { arcChain } from "@/lib/arcConfig";
import { useState } from "react";
import type { Hash } from "viem";

export default function TransactionStatus({ pending, error, hash, phase, unresolved = false, onCheck, onClearCancelled }: { pending: boolean; error: string; hash: Hash | null; phase?: "checking" | "wallet" | "confirming" | "syncing"; unresolved?: boolean; onCheck?: (hash?: string) => Promise<void>; onClearCancelled?: () => Promise<void> }) {
  const [recoveryHash, setRecoveryHash] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const messages = { checking: "Checking this transaction on Arc…", wallet: "Review and confirm in Privy. You can cancel in the wallet prompt.", confirming: "Transaction submitted. Waiting for Arc confirmation…", syncing: "Transaction confirmed. Updating the collection…" };
  return <div aria-live="polite" className="space-y-2">
    {pending && <p role="status" className="text-sm text-[var(--muted-text)]">{phase ? messages[phase] : "Confirm in your wallet, then wait for Arc to confirm…"}</p>}
    {error && <p role="alert" className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
    {hash && <a href={`${arcChain.blockExplorers?.default.url}/tx/${hash}`} target="_blank" rel="noreferrer" className="block text-xs font-semibold text-[#b55fbe] underline">{pending || unresolved ? "View submitted transaction" : error ? "View transaction details" : "View confirmed transaction"} ↗</a>}
    {unresolved && !pending && onCheck && <div className="space-y-3 rounded-xl border border-[var(--border-soft)] p-3">
      <p className="text-xs text-[var(--muted-text)]">Check the existing transaction before sending another one.</p>
      {!hash && <label className="block text-xs font-semibold">Transaction hash from your wallet<input aria-label="Transaction hash from your wallet" value={recoveryHash} onChange={(event) => setRecoveryHash(event.target.value)} placeholder="0x…" className="mt-2 w-full rounded-lg border border-[var(--border-soft)] bg-[var(--chip-bg)] p-2" /></label>}
      <button type="button" className="text-sm font-semibold text-[#b55fbe] underline" onClick={() => void onCheck(hash || recoveryHash)}>Check transaction status</button>
      {!hash && onClearCancelled && <div className="space-y-3 border-t border-[var(--border-soft)] pt-3">
        <label className="flex items-start gap-2 text-xs text-[var(--muted-text)]"><input type="checkbox" checked={cancelled} onChange={(event) => setCancelled(event.target.checked)} />I cancelled this request in my wallet and its activity shows no submitted transaction.</label>
        <button type="button" disabled={!cancelled} className="text-xs font-semibold text-[#b55fbe] underline disabled:opacity-40" onClick={() => { setCancelled(false); void onClearCancelled(); }}>Check wallet activity and enable retry</button>
      </div>}
    </div>}
  </div>;
}
