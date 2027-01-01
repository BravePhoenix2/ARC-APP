"use client";

import { useSendTransaction, useWallets } from "@privy-io/react-auth";
import { useRef, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { EmbeddedTransactionContext, type EmbeddedTransaction } from "@/hooks/useEmbeddedTransaction";
import { arcChain } from "@/lib/arcConfig";

const HASH = /^0x[a-fA-F0-9]{64}$/;
const PRIVY_APPROVAL_TIMEOUT = 90_000;

function timeout<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

function transactionHash(value: unknown): `0x${string}` | null {
  return typeof value === "string" && HASH.test(value)
    ? value as `0x${string}`
    : value && typeof value === "object" && typeof (value as Record<string, unknown>).hash === "string" && HASH.test((value as Record<string, unknown>).hash as string)
      ? (value as Record<string, `0x${string}`>).hash
      : null;
}

/**
 * Privy owns signing and the Arc client owns broadcasting. Keeping those as
 * separate phases avoids depending on Privy's internal broadcast promise and
 * gives recovery an exact nonce whenever the RPC response is interrupted.
 */
export default function PrivyTransactionProvider({ children }: { children: ReactNode }) {
  const { wallets, ready } = useWallets();
  const { sendTransaction } = useSendTransaction();
  const { address } = useAccount();
  const account = useArtiqAccount();
  const current = useRef({ address, identity: account.identity, verifiedWallet: account.walletAddress });
  current.current = { address, identity: account.identity, verifiedWallet: account.walletAddress };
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
    if (!Number.isSafeInteger(transaction.nonce) || transaction.nonce < 0) throw new Error("Arc returned an invalid wallet nonce. Refresh and try again.");
    if (current.current.identity !== account.identity || current.current.address?.toLowerCase() !== wallet.toLowerCase() || current.current.verifiedWallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Your account or wallet changed. Return to the original wallet before continuing.");

    await embedded.switchChain(arcChain.id);
    // Privy owns the complete approval + broadcast lifecycle. Passing the
    // nonce and gas estimate prevents a second request from being created if
    // the wallet UI is reopened, while avoiding the fragile sign-then-RPC
    // handoff that can lose the hash between those two promises.
    const request = sendTransaction({
      from: wallet,
      to: transaction.to,
      data: transaction.data,
      value: transaction.value,
      nonce: transaction.nonce,
      gasLimit: transaction.gas,
      chainId: transaction.chainId,
    }, {
      address: wallet,
      uiOptions: {
        showWalletUIs: true,
        description: "Approve this Artic transaction on Arc Testnet.",
        buttonText: "Approve transaction",
      },
    });
    const result = await timeout(request, PRIVY_APPROVAL_TIMEOUT, "Privy approval timed out. Reopen the wallet prompt and try again.");
    const hash = transactionHash(result);
    if (!hash) throw new Error("Privy returned no transaction hash. Check wallet activity before retrying.");
    return hash;
  }

  return <EmbeddedTransactionContext.Provider value={{ ready, address: embedded?.address ?? null, send }}>{children}</EmbeddedTransactionContext.Provider>;
}
