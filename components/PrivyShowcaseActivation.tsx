"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getIdentityToken, useCreateWallet, useIdentityToken, usePrivy, useSendTransaction, useWallets } from "@privy-io/react-auth";
import { privyShowcaseRejected, submitPrivyShowcaseStep, type ShowcaseStep, type ShowcaseWalletState } from "@/lib/showcaseWalletClient";

type Api = (path: string, body?: Record<string, unknown>) => Promise<unknown>;
export default function PrivyShowcaseActivation({ initial, api, autoVerify = false }: { initial: ShowcaseWalletState; api: Api; autoVerify?: boolean }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { identityToken: observedIdentityToken } = useIdentityToken();
  const { wallets, ready: walletsReady } = useWallets();
  const { createWallet } = useCreateWallet();
  const { sendTransaction } = useSendTransaction();
  const [state, setState] = useState(initial);
  const [address, setAddress] = useState("");
  const [authorized, setAuthorized] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Sign in with Privy to open minting.");
  const [error, setError] = useState("");
  const [hash, setHash] = useState("");
  const [recovery, setRecovery] = useState<{ key: string; hash: string } | null>(null);
  const pause = useRef(false);
  const mounted = useRef(true);
  const active = useRef(false);
  const autoAttempt = useRef("");
  const verifyCurrent = useRef<() => Promise<void>>(async () => {});
  const embedded = useMemo(() => wallets.filter((wallet) => wallet.walletClientType === "privy" && user?.linkedAccounts.some((account) => account.type === "wallet" && account.chainType === "ethereum" && account.address.toLowerCase() === wallet.address.toLowerCase())), [user, wallets]);
  const wallet = embedded.find((candidate) => candidate.address.toLowerCase() === address.toLowerCase());
  const identity = authenticated && user && wallet ? `${user.id}:${wallet.address.toLowerCase()}` : "";
  const current = useRef(identity); current.current = identity;
  const complete = state.items.every((item) => !!item.address);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pause.current = true; }; }, []);
  useEffect(() => {
    if (embedded.some((candidate) => candidate.address.toLowerCase() === address.toLowerCase())) return;
    setAddress(embedded.find((candidate) => candidate.address.toLowerCase() === state.owner?.toLowerCase())?.address || embedded[0]?.address || "");
  }, [address, embedded, state.owner]);
  function assertIdentity(expected: string) { if (!mounted.current || !expected || current.current !== expected) throw new Error("Your Privy account or wallet changed. Return to the original account before continuing."); }
  async function authorize(expected: string) {
    if (!wallet) throw new Error("Choose your embedded Privy wallet.");
    assertIdentity(expected);
    await wallet.switchChain(5042002);
    const accessToken = await getAccessToken();
    const identityToken = await getIdentityToken().catch(() => null) ?? observedIdentityToken;
    assertIdentity(expected);
    if (!accessToken) throw new Error("Sign in with Privy again before continuing.");
    const next = await api("connect", { wallet: wallet.address, accessToken, identityToken: identityToken || null }) as ShowcaseWalletState;
    assertIdentity(expected);
    setState(next); setAuthorized(expected);
  }
  async function connect() {
    if (!authenticated) { login({ loginMethods: ["email"] }); return; }
    setError(""); setBusy(true); setMessage("Verifying your Privy wallet…");
    try { await authorize(identity); setMessage("Privy wallet verified. Review the collection settings, then open minting."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Privy sign-in could not be verified."); }
    finally { if (mounted.current) setBusy(false); }
  }
  verifyCurrent.current = connect;
  useEffect(() => {
    if (!identity) { autoAttempt.current = ""; return; }
    if (!autoVerify || !ready || !walletsReady || busy || authorized === identity || autoAttempt.current === identity) return;
    autoAttempt.current = identity;
    void verifyCurrent.current();
  }, [autoVerify, ready, walletsReady, identity, busy, authorized]);
  async function createPrivyWallet() {
    setError(""); setBusy(true);
    try { await createWallet(); setMessage("Your Privy wallet is ready. Select it to continue."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Your Privy wallet could not be created."); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function run() {
    if (active.current || !consent || !wallet || !identity || complete) return;
    const expected = identity; const signingWallet = wallet.address;
    active.current = true; pause.current = false; setBusy(true); setError(""); setRecovery(null);
    try {
      await authorize(expected);
      while (!pause.current) {
        assertIdentity(expected);
        const step = await api("next", {}) as ShowcaseStep;
        assertIdentity(expected); setMessage(step.label); setHash(step.hash || "");
        const nextState = await api("state") as ShowcaseWalletState;
        assertIdentity(expected); setState(nextState);
        if (step.kind === "complete") break;
        if (step.kind === "recover") { setRecovery({ key: step.key, hash: "" }); break; }
        if (step.kind === "pending") { await new Promise((resolve) => setTimeout(resolve, 3000)); continue; }
        await submitPrivyShowcaseStep({ step, wallet: signingWallet, assertIdentity: () => assertIdentity(expected), api: (path, body) => api(path, body), send: sendTransaction, onUncertain: (key, pendingHash) => { if (mounted.current) setRecovery({ key, hash: pendingHash || "" }); } });
      }
      if (pause.current && mounted.current) setMessage("Activation paused. Confirmed steps and pending transaction hashes are saved.");
    } catch (cause) { if (mounted.current) setError(privyShowcaseRejected(cause) ? "Privy approval cancelled. You can resume when ready." : cause instanceof Error ? cause.message : "Check the saved Privy request before continuing."); }
    finally { active.current = false; if (mounted.current) setBusy(false); }
  }
  async function recover() {
    if (!recovery) return;
    setError("");
    try { assertIdentity(identity); await api("submitted", { key: recovery.key, hash: recovery.hash.trim() }); setRecovery(null); setMessage("Transaction hash saved. Resume activation to verify it."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The transaction hash could not be saved."); }
  }
  return <>
    <section className="panel"><h2>Collection settings</h2><div className="scroll"><table><thead><tr><th>Collection</th><th>Format</th><th>Mint price</th><th>Supply</th><th>Wallet limit</th><th>Status</th></tr></thead><tbody>{state.items.map((item) => <tr key={item.id}><td>{item.title}</td><td>{item.kind}</td><td>{item.price} USDC</td><td>{item.supply}</td><td>{item.walletLimit}</td><td>{item.address ? "Live" : "Ready to create"}</td></tr>)}</tbody></table></div><p className="small">Prices and supply stay as shown. The two free soulbound collections stay free; their tokens cannot be transferred or sold. Membership tokens include no events, access or other benefits. Artwork credits remain attached.</p></section>
    <section className="panel"><h2>Sign with Privy</h2>
      {!ready || (authenticated && !walletsReady) ? <p role="status">Loading Privy…</p> : !authenticated ? <><p>Sign in with your Artic email through Privy. Your embedded Privy wallet will own the collections and receive creator mint proceeds.</p><button onClick={() => void connect()}>Sign in with Privy</button></> : <>
        <p>{user?.email?.address || "Signed in with Privy"}</p>
        {!embedded.length ? <><p>Create your embedded Privy wallet to continue.</p><button disabled={busy} onClick={() => void createPrivyWallet()}>Create Privy wallet</button></> : <><label>Privy wallet <select aria-label="Privy wallet" value={address} disabled={busy} onChange={(event) => { setAddress(event.target.value); setAuthorized(""); }}>{embedded.map((candidate) => <option key={candidate.address} value={candidate.address}>{candidate.address}</option>)}</select></label><p className="small"><code>{address}</code></p><button disabled={busy || !identity} onClick={() => void connect()}>{authorized === identity ? "Verify Privy wallet again" : "Use this Privy wallet"}</button></>}
        <button className="secondary" disabled={busy} onClick={() => void logout()}>Sign out</button>
      </>}
      <p className="small">One updated NFT factory is created with mint controls and resale trading. Creation costs 2 test USDC per collection: 16 test USDC total, plus network gas. Confirmed steps are skipped on resume.</p><p className="small">Paid mints have a 2.5% fee deducted from creator proceeds and a 2% surcharge paid by the collector. Free mints have no platform fee. Test USDC has no monetary value.</p><p className="small">Platform wallet: <code>{state.recipient}</code></p>
      <label><input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} /> I approve these settings and want my selected Privy wallet to own all eight collections.</label>
      <div className="actions"><button disabled={busy || !consent || !identity || authorized !== identity || complete} onClick={() => void run()}>{complete ? "All collections are live" : busy ? "Approving with Privy…" : "Create collections and open minting"}</button><button className="secondary" disabled={!busy} onClick={() => { pause.current = true; setMessage("Pausing after the current Privy approval."); }}>Pause after this step</button></div>
      <p role="status">{complete ? "All eight collections are live. Open Artic to mint." : message}</p>{error && <p className="error" role="alert">{error}</p>}
      {hash && <p><a href={`https://testnet.arcscan.app/tx/${hash}`} target="_blank" rel="noreferrer">View transaction on Arcscan</a></p>}
      {recovery && <div><p>A Privy request was started. Enter its transaction hash before continuing so the payment or deployment is not repeated.</p><input aria-label="Pending Privy transaction hash" placeholder="0x… transaction hash" value={recovery.hash} onChange={(event) => setRecovery({ ...recovery, hash: event.target.value })} /><div className="actions"><button onClick={() => void recover()}>Verify saved transaction</button></div></div>}
    </section>
  </>;
}
