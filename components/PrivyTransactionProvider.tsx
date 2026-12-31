"use client";

import { useSendTransaction, useWallets } from "@privy-io/react-auth";
import { useRef, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { EmbeddedTransactionContext, type EmbeddedTransaction } from "@/hooks/useEmbeddedTransaction";
import { arcChain } from "@/lib/arcConfig";

/** Mount only inside PrivyProvider. Embedded wallets use Privy's own approval flow. */
export default function PrivyTransactionProvider({ children }: { children: ReactNode }) {
  const { wallets, ready } = useWallets();
  const { sendTransaction } = useSendTransaction();
  const { address } = useAccount();
  const account = useArtiqAccount();
  const current = useRef({ address, identity: account.identity, verifiedWallet: account.walletAddress });
  current.current = { address, identity: account.identity, verifiedWallet: account.walletAddress };
  const embedded = wallets.find((wallet) => wallet.walletClientType === "privy" && wallet.address.toLowerCase() === address?.toLowerCase());

  async function send(transaction: EmbeddedTransaction, wallet: string) {
    if (!ready || !embedded || embedded.address.toLowerCase() !== wallet.toLowerCase()) throw new Error("Your Privy wallet is still connecting. Try again in a moment.");
    if (!account.authenticated || account.walletAddress?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Sign in again to verify this Privy wallet.");
    if (transaction.chainId !== arcChain.id) throw new Error("Select Arc Testnet before continuing.");
    if (current.current.identity !== account.identity || current.current.address?.toLowerCase() !== wallet.toLowerCase() || current.current.verifiedWallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Your account or wallet changed. Return to the original wallet before continuing.");
    // Keep this request identical to the standalone Privy flow that created the
    // showcase contracts. Privy estimates gas for embedded wallets; passing a
    // client-side gasLimit can make its approval modal close before rendering.
    await embedded.switchChain(arcChain.id);
    const result = await sendTransaction({ from: wallet, to: transaction.to, data: transaction.data, value: transaction.value, chainId: transaction.chainId }, {
      address: wallet,
      uiOptions: { showWalletUIs: true, description: "Review this Artic transaction on Arc Testnet.", buttonText: "Confirm transaction" },
    });
    return result.hash;
  }

  return <EmbeddedTransactionContext.Provider value={{ ready, address: embedded?.address ?? null, send }}>{children}</EmbeddedTransactionContext.Provider>;
}
