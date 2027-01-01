"use client";

import { useEffect, useRef, useState } from "react";
import { usePublicClient, useWriteContract } from "wagmi";
import { encodeFunctionData, type Address, type Hash } from "viem";
import { arcChain } from "@/lib/arcConfig";
import { protocol, transactionError } from "@/lib/protocol";
import { boundedRead, matchesProtocolRequest, readProtocolRequest, walletRejected, type PendingProtocolRequest } from "@/lib/protocolSubmission";
import { useEmbeddedTransaction } from "@/hooks/useEmbeddedTransaction";
import { useWallet } from "@/hooks/useWallet";
import { useArtiqAccount } from "@/hooks/useArtiqAccount";
import { queueTesterActivity, syncTesterActivity } from "@/lib/testerActivityQueue";

type Phase = "checking" | "wallet" | "confirming" | "syncing";
type Confirmation = (hash: Hash) => Promise<void>;
type Tracked = { key: string; request: PendingProtocolRequest; after?: Confirmation };

export function useProtocolTransaction() {
  const wallet = useWallet();
  const account = useArtiqAccount();
  const embedded = useEmbeddedTransaction();
  const client = usePublicClient({ chainId: arcChain.id });
  const { writeContractAsync } = useWriteContract();
  const effectiveAddress = (wallet.address ?? embedded?.address ?? null) as Address | null;
  const effectiveConnected = wallet.isConnected || Boolean(embedded?.address);
  const contextKey = JSON.stringify([account.identity ?? null, effectiveAddress?.toLowerCase() ?? null, arcChain.id]);
  const storageKey = `artiq:protocol-request:v1:${contextKey}`;
  const currentContext = useRef(contextKey); currentContext.current = contextKey;
  const active = useRef(false);
  const tracked = useRef<Tracked | null>(null);
  const [pending, setPending] = useState(false);
  const [phase, setPhase] = useState<Phase>("checking");
  const [feedback, setFeedback] = useState<{ key: string; error: string; hash: Hash | null; request: PendingProtocolRequest | null }>({ key: contextKey, error: "", hash: null, request: null });
  const error = feedback.key === contextKey ? feedback.error : "";
  const hash = feedback.key === contextKey ? feedback.hash : null;
  const unresolved = feedback.key === contextKey && !!feedback.request;

  useEffect(() => {
    let request: PendingProtocolRequest | null = null;
    try { request = readProtocolRequest(localStorage.getItem(storageKey)); } catch { /* Memory recovery still works when browser storage is disabled. */ }
    if (request && request.from.toLowerCase() === effectiveAddress?.toLowerCase()) {
      tracked.current = { key: contextKey, request };
      setFeedback({ key: contextKey, hash: request.hash ?? null, error: "Check your previous wallet request before sending another transaction.", request });
    }
  }, [contextKey, storageKey, effectiveAddress]);

  function setError(value: string) {
    if (currentContext.current === contextKey) setFeedback((current) => ({ key: contextKey, error: value, hash: current.key === contextKey ? current.hash : null, request: current.key === contextKey ? current.request : null }));
  }
  function saveRequest(request: PendingProtocolRequest | null, after?: Confirmation) {
    if (currentContext.current === contextKey) {
      if (request) tracked.current = { key: contextKey, request, after: after ?? (tracked.current?.key === contextKey ? tracked.current.after : undefined) };
      else if (tracked.current?.key === contextKey) tracked.current = null;
    }
    try { if (request) localStorage.setItem(storageKey, JSON.stringify(request)); else localStorage.removeItem(storageKey); } catch { /* Keep the in-memory record. */ }
    if (currentContext.current === contextKey) setFeedback((current) => ({ key: contextKey, error: current.key === contextKey ? current.error : "", hash: request?.hash ?? (current.key === contextKey ? current.hash : null), request }));
  }
  function assertContext() {
    if (currentContext.current !== contextKey) throw new Error("Your account or wallet changed. Return to the original wallet before continuing.");
  }

  async function confirm(request: PendingProtocolRequest, after?: Confirmation, wait = true) {
    if (!client || !request.hash) throw new Error("Open your wallet’s transaction activity and enter the submitted transaction hash below.");
    setPhase("confirming");
    let receipt;
    try {
      receipt = await boundedRead(wait
        ? client.waitForTransactionReceipt({ hash: request.hash, confirmations: 1, timeout: 45_000, pollingInterval: 2_000 })
        : client.getTransactionReceipt({ hash: request.hash }), wait ? 48_000 : 15_000);
    } catch {
      throw new Error("The transaction was submitted, but Arc could not confirm its status. Use Check transaction status below; this will not send it again.");
    }
    if (receipt.from.toLowerCase() !== request.from.toLowerCase() || receipt.to?.toLowerCase() !== request.to.toLowerCase()) throw new Error("This receipt does not match the submitted wallet and contract.");
    saveRequest(null);
    if (receipt.status !== "success") throw new Error("The transaction reverted. No action was recorded. You can try again.");
    queueTesterActivity(request.hash, receipt.from);
    if (account.authenticated) void syncTesterActivity(request.hash, account.headers);
    setPhase("syncing");
    await after?.(request.hash);
  }

  async function checkStatus(value?: string) {
    if (active.current || !client) return;
    const saved = tracked.current?.key === contextKey ? tracked.current : null;
    if (!saved) return;
    active.current = true; setPending(true); setError("");
    try {
      const candidate = value?.trim() || saved.request.hash;
      if (!candidate || !/^0x[a-fA-F0-9]{64}$/.test(candidate)) throw new Error("Enter the complete transaction hash from your wallet’s activity.");
      assertContext();
      if (saved.request.hash && candidate.toLowerCase() !== saved.request.hash.toLowerCase()) throw new Error("Check the saved transaction before verifying a different transaction.");
      if (!saved.request.hash) {
        const transaction = await boundedRead(client.getTransaction({ hash: candidate as Hash }), 15_000);
        if (!matchesProtocolRequest(saved.request, transaction)) throw new Error("This transaction does not match the wallet request. Check the wallet, contract, amount and action.");
      }
      const request = { ...saved.request, hash: candidate as Hash };
      saveRequest(request, saved.after);
      await confirm(request, saved.after, false);
    } catch (cause) { setError(transactionError(cause)); }
    finally { active.current = false; setPending(false); }
  }

  // Called only after the user confirms cancellation in the wallet. An advanced
  // nonce means the unknown request may have been submitted and cannot be cleared.
  async function clearCancelledRequest() {
    if (active.current || !client) return;
    const saved = tracked.current?.key === contextKey ? tracked.current.request : null;
    if (!saved || saved.hash || saved.nonce === undefined) return;
    active.current = true; setPending(true); setPhase("checking"); setError("");
    try {
      const [confirmed, waiting] = await boundedRead(Promise.all([
        client.getTransactionCount({ address: saved.from, blockTag: "latest" }),
        client.getTransactionCount({ address: saved.from, blockTag: "pending" }),
      ]), 15_000);
      assertContext();
      if (confirmed !== saved.nonce || waiting !== saved.nonce) throw new Error("Your wallet has new or pending activity. Find the transaction hash in your wallet and check its status before retrying.");
      saveRequest(null);
    } catch (cause) { setError(transactionError(cause)); }
    finally { active.current = false; setPending(false); }
  }

  async function run(action: (write: typeof writeContractAsync) => Promise<Hash>, after?: Confirmation) {
    if (active.current) return;
    setError("");
    // Another component may have submitted a request since this one rendered.
    let saved = tracked.current?.key === contextKey ? tracked.current.request : null;
    try { saved = readProtocolRequest(localStorage.getItem(storageKey)) ?? saved; } catch { /* Use memory. */ }
    if (saved) { saveRequest(saved); setError("Check your previous wallet request before sending another transaction."); return; }
    if (!protocol.isTestnet) { setError("These new features are available on Arc Testnet only."); return; }
    if (!effectiveConnected || !effectiveAddress) { setError("Sign in with your embedded Privy wallet to continue."); return; }
    if (!client) { setError("Arc is unavailable. Please try again."); return; }
    active.current = true; setPending(true); setPhase("checking");
    if (currentContext.current === contextKey) setFeedback({ key: contextKey, error: "", hash: null, request: null });
    let request: PendingProtocolRequest | undefined;
    try {
      if (wallet.isWrongNetwork && !embedded) { await wallet.switchToArc(); return; }
      const forwardWrite = writeContractAsync as (parameters: Parameters<typeof writeContractAsync>[0]) => ReturnType<typeof writeContractAsync>;
      const guardedWrite = (async (parameters: Parameters<typeof writeContractAsync>[0]) => {
        assertContext();
        const from = effectiveAddress as Address;
        const suppliedAccount = typeof parameters.account === "string" ? parameters.account : parameters.account?.address;
        if ((suppliedAccount && suppliedAccount.toLowerCase() !== from.toLowerCase()) || (parameters.chainId && parameters.chainId !== arcChain.id)) throw new Error("The transaction does not match your selected wallet or Arc Testnet.");
        if (embedded && !embedded.ready) throw new Error("Your Privy wallet is still connecting. Try again in a moment.");
        if (embedded?.address?.toLowerCase() === from.toLowerCase() && (!account.authenticated || account.walletAddress?.toLowerCase() !== from.toLowerCase())) throw new Error("Sign in again to verify this Privy wallet.");
        const data = encodeFunctionData(parameters);
        // A failed estimate never opens a wallet prompt or sends funds.
        const [estimate, nonce] = await boundedRead(Promise.all([
          client.estimateContractGas({ ...parameters, account: from }),
          client.getTransactionCount({ address: from, blockTag: "pending" }),
        ]), 30_000);
        assertContext();
        let otherRequest: PendingProtocolRequest | null = null;
        try { otherRequest = readProtocolRequest(localStorage.getItem(storageKey)); } catch { /* Use memory. */ }
        if (otherRequest) { saveRequest(otherRequest); throw new Error("Check your previous wallet request before sending another transaction."); }
        const gas = parameters.gas ?? (estimate * BigInt(120) + BigInt(99)) / BigInt(100);
        request = { from, to: parameters.address, data, value: (parameters.value ?? BigInt(0)).toString(), nonce };
        saveRequest(request, after); setPhase("wallet");
        try {
          const hash = embedded?.address?.toLowerCase() === from.toLowerCase()
            ? await embedded.send({ to: parameters.address, data, value: BigInt(request.value), gas, nonce, chainId: arcChain.id }, from)
            : await forwardWrite({ ...parameters, account: from, gas });
          if (!/^0x[a-fA-F0-9]{64}$/.test(hash)) throw new Error("The wallet did not return a transaction hash. Check its activity before continuing.");
          request = { ...request, hash };
          saveRequest(request, after);
          return hash;
        } catch (cause) {
          if (walletRejected(cause)) saveRequest(null);
          throw cause;
        }
      }) as typeof writeContractAsync;
      const transaction = await action(guardedWrite);
      // Protocol setup also supports callers deploying bytecode with a wallet client.
      if (request) await confirm({ ...request, hash: transaction }, after);
      else {
        if (currentContext.current === contextKey) setFeedback({ key: contextKey, error: "", hash: transaction, request: null });
        const receipt = await boundedRead(client.waitForTransactionReceipt({ hash: transaction, confirmations: 1, timeout: 45_000 }), 48_000);
        if (receipt.status !== "success") throw new Error("The transaction reverted. No action was recorded.");
        queueTesterActivity(transaction, receipt.from);
        if (account.authenticated) void syncTesterActivity(transaction, account.headers);
        await after?.(transaction);
      }
    } catch (cause) {
      const message = transactionError(cause);
      const uncertain = request && !request.hash && !walletRejected(cause);
      const recoveryNote = "Check your wallet’s activity before retrying. Verify any submitted transaction hash below.";
      setError(`${message}${uncertain && !message.toLowerCase().includes("check your wallet") ? ` ${recoveryNote}` : ""}`);
    } finally { active.current = false; setPending(false); }
  }
  return { ...wallet, address: effectiveAddress ?? undefined, isConnected: effectiveConnected, client, run, pending, phase, unresolved, error, hash, setError, checkStatus, clearCancelledRequest };
}
