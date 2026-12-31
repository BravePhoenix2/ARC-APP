import React from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider } from "@privy-io/react-auth";
import PrivyShowcaseActivation from "../components/PrivyShowcaseActivation";
import { arcChain } from "../lib/arcConfig";
import type { ShowcaseWalletState } from "../lib/showcaseWalletClient";

const fragment = location.hash.slice(1);
if (fragment) { sessionStorage.setItem("artic:showcase:local-access", fragment); history.replaceState(null, "", "/"); }
const access = sessionStorage.getItem("artic:showcase:local-access") || "";
const container = document.getElementById("privy-root")!;
const root = createRoot(container);
async function api(path: string, data?: Record<string, unknown>) {
  const response = await fetch(`/api/${path}`, { method: data === undefined ? "GET" : "POST", headers: { "X-Artic-Activation": access, ...(data === undefined ? {} : { "Content-Type": "application/json" }) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const body = await response.json(); if (!response.ok) throw new Error(body.error || "This step could not finish. Saved transactions are retained."); return body;
}
class PrivyBoundary extends React.Component<React.PropsWithChildren, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  render() { return this.state.error ? <section className="panel"><h2>Privy sign-in could not load</h2><p>Reload this page to retry your Privy session. Your saved collection progress is retained.</p><button onClick={() => location.reload()}>Retry Privy</button></section> : this.props.children; }
}
api("state").then((state: ShowcaseWalletState) => {
  if (!state.privyAppId) throw new Error("Privy sign-in is not configured.");
  root.render(<PrivyBoundary><PrivyProvider appId={state.privyAppId} clientId={state.privyClientId} config={{ loginMethods: ["email"], defaultChain: arcChain, supportedChains: [arcChain], externalWallets: { disableAllExternalWallets: true }, embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" }, showWalletUIs: true, priceDisplay: { primary: "native-token", secondary: null } }, appearance: { theme: "dark", accentColor: "#F14B94", walletChainType: "ethereum-only", walletList: [] } }}><PrivyShowcaseActivation initial={state} api={api} autoVerify /></PrivyProvider></PrivyBoundary>);
}).catch(() => { root.render(<section className="panel"><h2>Open the current activation link</h2><p>Use the private link from this workspace to load your Privy signing page. No transactions were sent.</p></section>); });
