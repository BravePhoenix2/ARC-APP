"use client";

import { createContext, useContext } from "react";
import type { Address, Hash, Hex } from "viem";

export type EmbeddedTransaction = { to: Address; data: Hex; value: bigint; gas: bigint; chainId: number };
export type EmbeddedSender = { ready: boolean; address: string | null; send: (transaction: EmbeddedTransaction, wallet: string) => Promise<Hash> };
export const EmbeddedTransactionContext = createContext<EmbeddedSender | null>(null);
export function useEmbeddedTransaction() { return useContext(EmbeddedTransactionContext); }
