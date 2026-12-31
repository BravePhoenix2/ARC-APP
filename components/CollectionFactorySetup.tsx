"use client";

import { useState } from "react";
import { useWalletClient } from "wagmi";
import { keccak256, zeroAddress, type Abi, type Address, type Hash, type Hex } from "viem";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { useProtocolTransaction } from "@/hooks/useProtocolTransaction";
import { useTransactionRecovery } from "@/hooks/useTransactionRecovery";
import { arcChain } from "@/lib/arcConfig";
import RegistrationRecovery from "@/components/RegistrationRecovery";
import TransactionStatus from "@/components/TransactionStatus";

export default function CollectionFactorySetup({ itemId, recipient, feeBps, surchargeBps, disabled, onReady }: {
  itemId: string; recipient: Address | null; feeBps?: bigint; surchargeBps?: bigint; disabled: boolean; onReady: () => Promise<unknown>;
}) {
  const account = useArtiqAccount();
  const tx = useProtocolTransaction();
  const { data: wallet } = useWalletClient();
  const [saving, setSaving] = useState(false);
  const recovery = useTransactionRecovery(account.identity && account.walletAddress ? {
    accountId: account.identity, walletAddress: account.walletAddress, chainId: arcChain.id, itemId, operation: "collection-factory",
  } : null);
  const setupKey = (bytecode: Hex) => ["artic:creator-factory", account.walletAddress?.toLowerCase(), recipient?.toLowerCase(), feeBps, surchargeBps, keccak256(bytecode)].join(":");
  async function attach(value: string) {
    tx.setError("");
    setSaving(true);
    try {
      if (!/^0x[a-fA-F0-9]{64}$/.test(value)) throw new Error("Enter the complete setup transaction hash.");
      if (tx.client) {
        const receipt = await tx.client.getTransactionReceipt({ hash: value as Hash });
        if (receipt.from.toLowerCase() !== account.walletAddress?.toLowerCase()) throw new Error("Select the wallet that submitted this setup.");
        if (receipt.status === "reverted") { recovery.clear(value as Hash); throw new Error("The setup transaction reverted. You can enable the controls again."); }
      }
      const response = await fetch(`/api/items/${encodeURIComponent(itemId)}/factory-setup`, {
        method: "POST", headers: { ...account.headers, "Content-Type": "application/json" }, body: JSON.stringify({ txHash: value }), signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "The setup transaction could not be verified. Retry without deploying again.");
      try {
        const artifacts = await import("@/lib/contracts/studio-deployments.json");
        localStorage.setItem(setupKey(artifacts.ArticStudioFactory.bytecode as Hex), value);
      } catch { /* The confirmed server binding remains valid without a local shortcut. */ }
      recovery.clear(value as Hash);
      await onReady();
      return true;
    } catch (error) { tx.setError(error instanceof Error ? error.message : "Setup could not be saved. Retry its transaction hash."); return false; }
    finally { setSaving(false); }
  }
  async function enable() {
    if (!account.authenticated) { account.login(); return; }
    if (!tx.isConnected || !account.walletAddress) { account.connectWallet(); return; }
    if (!wallet || !recipient || feeBps === undefined || surchargeBps === undefined) { tx.setError("Wait for the wallet and platform fee check, then retry."); return; }
    try { recovery.assertCanStart(); } catch (error) { tx.setError((error as Error).message); return; }
    try {
      const artifacts = await import("@/lib/contracts/studio-deployments.json");
      const artifact = artifacts.ArticStudioFactory;
      let savedHash: string | null = null;
      try { savedHash = localStorage.getItem(setupKey(artifact.bytecode as Hex)); } catch { /* Hash recovery remains available without storage. */ }
      if (savedHash && /^0x[a-fA-F0-9]{64}$/.test(savedHash)) { await attach(savedHash); return; }
      await tx.run(async () => {
        const hash = await wallet.deployContract({ account: account.walletAddress as Address, chain: arcChain, abi: artifact.abi as Abi, bytecode: artifact.bytecode as Hex, args: [recipient, feeBps, surchargeBps] });
        recovery.capture(hash, zeroAddress);
        return hash;
      }, async (hash) => { await attach(hash); });
    } catch (error) { tx.setError(error instanceof Error ? error.message : "The current collection setup could not be loaded. Retry."); }
  }
  return <section aria-label="Enable collection controls" className="mt-4 space-y-3 rounded-xl border border-[var(--border-soft)] p-4">
    <h3 className="text-sm font-semibold">Enable mint controls and NFT trading</h3>
    <p className="text-xs leading-6 text-[var(--muted-text)]">This collection needs the current mint controls. Enable them once with your creator wallet to use ordered phase prices, end minting early and open resale listings and offers. This setup uses network gas; the collection creation fee is 2 test USDC.</p>
    <button type="button" className="gallery-button px-4 py-3 text-xs text-white disabled:opacity-40" disabled={disabled || tx.pending || saving || !!recovery.record || (account.walletAddress ? !recovery.ready : false)} onClick={() => void enable()}>{tx.pending || saving ? "Enabling collection controls…" : !account.authenticated ? "Sign in to enable controls" : !tx.isConnected ? "Connect wallet to enable controls" : "Enable collection controls"}</button>
    <RegistrationRecovery operation="factory setup" hash={recovery.record?.hash || null} busy={tx.pending || saving} disabled={!account.walletAddress || tx.isWrongNetwork} storageUnavailable={recovery.storageUnavailable} onRecover={async (value) => { await attach(value); }} />
    <TransactionStatus pending={tx.pending} error={tx.error} hash={tx.hash} phase={tx.phase} unresolved={tx.unresolved} onCheck={tx.checkStatus} onClearCancelled={tx.clearCancelledRequest} />
  </section>;
}
