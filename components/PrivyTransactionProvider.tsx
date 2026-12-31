"use client";

import { useModalStatus, useWallets } from "@privy-io/react-auth";
import { useEffect, useRef, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { EmbeddedTransactionContext, type EmbeddedTransaction } from "@/hooks/useEmbeddedTransaction";
import { arcChain } from "@/lib/arcConfig";

const transactionHashPattern = /^0x[a-fA-F0-9]{64}$/;

function extractTransactionHash(value: unknown): `0x${string}` | null {
  if (typeof value === "string" && transactionHashPattern.test(value)) return value as `0x${string}`;
  if (!value || typeof value !== "object") return null;
  for (const key of ["hash", "transactionHash", "result"]) {
    const candidate = (value as Record<string, unknown>)[key];
    if (typeof candidate === "string" && transactionHashPattern.test(candidate)) return candidate as `0x${string}`;
  }
  return null;
}

/** Mount only inside PrivyProvider. Embedded wallets use Privy's own approval flow. */
export default function PrivyTransactionProvider({ children }: { children: ReactNode }) {
  const { wallets, ready } = useWallets();
  const { isOpen: privyModalOpen } = useModalStatus();
  const { address } = useAccount();
  const account = useArtiqAccount();
  const current = useRef({ address, identity: account.identity, verifiedWallet: account.walletAddress });
  const modalOpen = useRef(privyModalOpen);
  current.current = { address, identity: account.identity, verifiedWallet: account.walletAddress };
  useEffect(() => { modalOpen.current = privyModalOpen; }, [privyModalOpen]);
  const embedded = wallets.find((wallet) =>
    (wallet.walletClientType === "privy" || wallet.walletClientType === "privy-v2") &&
    wallet.address.toLowerCase() === (account.walletAddress || address || "").toLowerCase());

  async function send(transaction: EmbeddedTransaction, wallet: string) {
    if (!ready) throw new Error("Your Privy wallet is still connecting. Try again in a moment.");
    if (!embedded || embedded.address.toLowerCase() !== wallet.toLowerCase()) {
      if (!account.authenticated || account.walletAddress?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Sign in again to verify this Privy wallet.");
      throw new Error("Your Privy wallet is still connecting. Try again in a moment.");
    }
    if (!account.authenticated || account.walletAddress?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Sign in again to verify this Privy wallet.");
    if (transaction.chainId !== arcChain.id) throw new Error("Select Arc Testnet before continuing.");
    if (current.current.identity !== account.identity || current.current.address?.toLowerCase() !== wallet.toLowerCase() || current.current.verifiedWallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Your account or wallet changed. Return to the original wallet before continuing.");
    // Use the selected embedded wallet's Privy provider directly. This avoids
    // routing a Privy wallet through the browser-wallet connector and lets the
    // provider own the approval UI and gas estimation.
    await embedded.switchChain(arcChain.id);
    const provider = await embedded.getEthereumProvider();
    const request = provider.request({
      method: "eth_sendTransaction",
      params: [{ from: wallet, to: transaction.to, data: transaction.data, value: `0x${transaction.value.toString(16)}`, gas: `0x${transaction.gas.toString(16)}` }],
    }) as Promise<unknown>;
    // Privy can close its sheet without settling the promise when the embedded
    // wallet rejects the request before it reaches the approval screen. Detect
    // that transition so the page unblocks; the caller has already saved the
    // request and will require status verification before another send.
    const modalClosed = new Promise<never>((_, reject) => {
      const started = Date.now();
      let sawOpen = false;
      const check = () => {
        if (modalOpen.current) sawOpen = true;
        if (sawOpen && !modalOpen.current) {
          reject(new Error("Privy closed the approval window before returning a transaction hash. Check your wallet activity before retrying."));
          return;
        }
        if (Date.now() - started >= 12_000) {
          reject(new Error("Privy did not return a transaction hash. Check your wallet activity before retrying."));
          return;
        }
        globalThis.setTimeout(check, 100);
      };
      globalThis.setTimeout(check, 100);
    });
    void request.catch(() => undefined);
    const result = await Promise.race([request, modalClosed]);
    const hash = extractTransactionHash(result);
    if (!hash) throw new Error("Privy did not return a valid transaction hash. Check your wallet activity before retrying.");
    return hash;
  }

  return <EmbeddedTransactionContext.Provider value={{ ready, address: embedded?.address ?? null, send }}>{children}</EmbeddedTransactionContext.Provider>;
}
