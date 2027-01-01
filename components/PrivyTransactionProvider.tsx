"use client";

import { useSignTransaction, useWallets } from "@privy-io/react-auth";
import { useRef, type ReactNode } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { EmbeddedTransactionContext, type EmbeddedTransaction } from "@/hooks/useEmbeddedTransaction";
import { arcChain } from "@/lib/arcConfig";

const HASH = /^0x[a-fA-F0-9]{64}$/;
const HEX = /^0x[0-9a-fA-F]+$/;
const PRIVY_APPROVAL_TIMEOUT = 90_000;
const ARC_BROADCAST_TIMEOUT = 45_000;

function timeout<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

function signedPayload(value: unknown): `0x${string}` | null {
  const candidate = typeof value === "string"
    ? value
    : value && typeof value === "object"
      ? (value as Record<string, unknown>).signature
      : null;
  return typeof candidate === "string" && HEX.test(candidate) ? candidate as `0x${string}` : null;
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
  const { signTransaction } = useSignTransaction();
  const client = usePublicClient({ chainId: arcChain.id });
  const { address } = useAccount();
  const account = useArtiqAccount();
  const current = useRef({ address, identity: account.identity, verifiedWallet: account.walletAddress });
  current.current = { address, identity: account.identity, verifiedWallet: account.walletAddress };
  const embedded = wallets.find((wallet) =>
    (wallet.walletClientType === "privy" || wallet.walletClientType === "privy-v2") &&
    wallet.address.toLowerCase() === (account.walletAddress || address || "").toLowerCase());

  async function send(transaction: EmbeddedTransaction, wallet: string) {
    if (!ready) throw new Error("Your Privy wallet is still connecting. Try again in a moment.");
    if (!client) throw new Error("Arc is unavailable. Please try again.");
    if (!embedded || embedded.address.toLowerCase() !== wallet.toLowerCase()) {
      if (!account.authenticated || account.walletAddress?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Sign in again to verify this Privy wallet.");
      throw new Error("Your Privy wallet is still connecting. Try again in a moment.");
    }
    if (!account.authenticated || account.walletAddress?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Sign in again to verify this Privy wallet.");
    if (transaction.chainId !== arcChain.id) throw new Error("Select Arc Testnet before continuing.");
    if (!Number.isSafeInteger(transaction.nonce) || transaction.nonce < 0) throw new Error("Arc returned an invalid wallet nonce. Refresh and try again.");
    if (current.current.identity !== account.identity || current.current.address?.toLowerCase() !== wallet.toLowerCase() || current.current.verifiedWallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Your account or wallet changed. Return to the original wallet before continuing.");

    await embedded.switchChain(arcChain.id);
    const approval = signTransaction({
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
    const signed = await timeout(approval, PRIVY_APPROVAL_TIMEOUT, "Privy approval timed out. Reopen the wallet prompt and try again.");
    const raw = signedPayload(signed);
    if (!raw) throw new Error("Privy returned an invalid signed transaction. No transaction was broadcast.");

    const broadcast = await timeout(client.sendRawTransaction({ serializedTransaction: raw }), ARC_BROADCAST_TIMEOUT, "Arc did not return a transaction hash. Check wallet activity before retrying.");
    const hash = transactionHash(broadcast);
    if (!hash) throw new Error("Arc did not return a valid transaction hash. Check wallet activity before retrying.");
    return hash;
  }

  return <EmbeddedTransactionContext.Provider value={{ ready, address: embedded?.address ?? null, send }}>{children}</EmbeddedTransactionContext.Provider>;
}
