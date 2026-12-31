/* Local operator page. The server supplies only public transaction payloads. */
const byId = (id) => document.getElementById(id);
const fragment = location.hash.slice(1);
if (fragment) { sessionStorage.setItem("artic:showcase:local-access", fragment); history.replaceState(null, "", "/"); }
const access = sessionStorage.getItem("artic:showcase:local-access") || "";
const providers = new Map();
let selected;
let wallet;
let busy = false;
let pause = false;
let recoveryKey;
let complete = false;
const chainId = "0x4cef52";
function status(message, error = false) { byId("status").textContent = message; byId("status").className = error ? "error" : ""; }
async function api(path, data) {
  const response = await fetch(`/api/${path}`, { method: data === undefined ? "GET" : "POST", headers: { "X-Artic-Activation": access, ...(data === undefined ? {} : { "Content-Type": "application/json" }) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const body = await response.json(); if (!response.ok) throw new Error(body.error || "This step could not finish. Saved transactions are retained."); return body;
}
function show(state) {
  byId("recipient").textContent = state.recipient;
  byId("items").replaceChildren(...state.items.map((item) => {
    const row = document.createElement("tr");
    for (const value of [item.title, item.kind, `${item.price} USDC`, item.supply, item.walletLimit, item.address ? "Live" : "Ready to create"]) { const cell = document.createElement("td"); cell.textContent = String(value); row.append(cell); }
    return row;
  }));
  complete = state.items.every((item) => item.address);
  if (complete) { status("All eight collections are live. Open Artic to mint."); byId("run").disabled = true; }
}
function controls() { byId("run").disabled = complete || busy || !wallet || !byId("consent").checked; byId("connect").disabled = busy; byId("providers").disabled = busy; byId("stop").disabled = !busy; }
function addProvider(id, name, provider) {
  if (providers.has(id)) return;
  if (!providers.size) byId("providers").replaceChildren();
  providers.set(id, provider); const option = document.createElement("option"); option.value = id; option.textContent = name; byId("providers").append(option);
}
window.addEventListener("eip6963:announceProvider", (event) => { if (event.detail?.info?.uuid && event.detail?.provider?.request) addProvider(event.detail.info.uuid, event.detail.info.name, event.detail.provider); });
window.dispatchEvent(new Event("eip6963:requestProvider"));
setTimeout(() => {
  if (!providers.size && window.ethereum?.request) addProvider("injected", "Browser wallet", window.ethereum);
  if (!providers.size) { byId("providers").replaceChildren(new Option("No browser wallet found", "")); status("Open this page in a browser with your wallet extension installed."); }
}, 500);
async function assertWallet() {
  if (!selected || !wallet) throw new Error("Connect your wallet first.");
  const accounts = await selected.request({ method: "eth_accounts" });
  if (!accounts[0] || accounts[0].toLowerCase() !== wallet.toLowerCase()) throw new Error("The wallet account changed. Reconnect the original wallet before continuing.");
  if (BigInt(await selected.request({ method: "eth_chainId" })) !== BigInt(5042002)) throw new Error("Switch your wallet to Arc Testnet before continuing.");
}
byId("connect").addEventListener("click", async () => {
  try {
    selected = providers.get(byId("providers").value); if (!selected) throw new Error("Choose an installed wallet.");
    const accounts = await selected.request({ method: "eth_requestAccounts" }); if (!accounts[0]) throw new Error("Select your wallet account.");
    wallet = accounts[0];
    if (BigInt(await selected.request({ method: "eth_chainId" })) !== BigInt(5042002)) {
      try { await selected.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] }); }
      catch (error) { if (error.code !== 4902) throw error; await selected.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: "Arc Testnet", nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 }, rpcUrls: ["https://rpc.testnet.arc.io"], blockExplorerUrls: ["https://testnet.arcscan.app"] }] }); }
    }
    await assertWallet(); show(await api("connect", { wallet })); byId("wallet").textContent = `Collection owner: ${wallet}`; status("Wallet connected. Review the settings, then create the collections."); controls();
  } catch (error) { wallet = undefined; controls(); status(error.message || "Wallet connection was cancelled.", true); }
});
byId("consent").addEventListener("change", controls);
byId("stop").addEventListener("click", () => { pause = true; status("Pausing after the current wallet step. Saved transactions will resume safely."); });
byId("run").addEventListener("click", async () => {
  busy = true; pause = false; controls(); byId("recovery").hidden = true;
  try {
    await assertWallet();
    while (!pause) {
      const step = await api("next", {}); status(step.label); show(await api("state"));
      byId("transaction").hidden = !step.hash;
      if (step.hash) byId("transaction").href = `https://testnet.arcscan.app/tx/${step.hash}`;
      if (step.kind === "complete") break;
      if (step.kind === "recover") { recoveryKey = step.key; byId("recovery").hidden = false; break; }
      if (step.kind === "pending") { await new Promise((resolve) => setTimeout(resolve, 3000)); continue; }
      await assertWallet();
      if (step.transaction.from.toLowerCase() !== wallet.toLowerCase() || BigInt(step.transaction.chainId) !== BigInt(5042002)) throw new Error("The prepared transaction does not match this wallet or network.");
      await api("request", { key: step.key });
      try {
        const hash = await selected.request({ method: "eth_sendTransaction", params: [step.transaction] });
        if (!/^0x[a-fA-F0-9]{64}$/.test(hash)) throw new Error("Check your wallet for the submitted transaction hash.");
        await api("submitted", { key: step.key, hash });
      } catch (error) {
        if (error.code === 4001) await api("rejected", { key: step.key });
        else { recoveryKey = step.key; byId("recovery").hidden = false; }
        throw error;
      }
    }
  } catch (error) { status(error.code === 4001 ? "Transaction cancelled. You can resume when ready." : error.message || "Check the saved wallet request before continuing.", true); }
  finally { busy = false; controls(); }
});
byId("recover").addEventListener("click", async () => {
  try { await assertWallet(); await api("submitted", { key: recoveryKey, hash: byId("hash").value.trim() }); byId("recovery").hidden = true; status("Transaction hash saved. Resume activation to verify it."); }
  catch (error) { status(error.message, true); }
});
api("state").then((state) => { show(state); if (!state.items.every((item) => item.address)) status("Connect your wallet to open minting."); }).catch((error) => status(error.message, true));
