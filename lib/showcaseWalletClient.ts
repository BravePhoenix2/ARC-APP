import type { ActivationTransaction } from "./showcaseActivation";

export type ShowcaseWalletState = { chainId: number; recipient: string; owner?: string; factory?: string; origin: string; creationFee: string; privyAppId: string; privyClientId?: string; items: Array<{ id: string; title: string; kind: string; price: number; supply: number; walletLimit: number; address?: string | null }> };
export type ShowcaseStep = { kind: "sign" | "pending" | "recover" | "complete"; label: string; key: string; hash?: string; transaction?: ActivationTransaction };

export function privyShowcaseTransaction(transaction: ActivationTransaction, wallet: string) {
  if (transaction.from.toLowerCase() !== wallet.toLowerCase() || BigInt(transaction.chainId) !== BigInt(5042002)) throw new Error("The prepared transaction does not match your Privy wallet or Arc Testnet.");
  return { from: transaction.from, ...(transaction.to ? { to: transaction.to } : {}), data: transaction.data, value: BigInt(transaction.value), chainId: 5042002 };
}

/** Only an explicit wallet rejection clears an uncertain request. */
export function privyShowcaseRejected(error: unknown) {
  const seen = new Set<unknown>(); let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current); const value = current as { code?: unknown; name?: unknown; cause?: unknown };
    if (value.code === 4001 || value.name === "UserRejectedRequestError" || value.code === "user_rejected_request") return true;
    current = value.cause;
  }
  return false;
}

export async function submitPrivyShowcaseStep(options: {
  step: ShowcaseStep; wallet: string; assertIdentity: () => void;
  api: (path: string, body: Record<string, unknown>) => Promise<unknown>;
  send: (transaction: ReturnType<typeof privyShowcaseTransaction>, options: { address: string; uiOptions: { showWalletUIs: boolean; description: string; buttonText: string } }) => Promise<{ hash: string }>;
  onUncertain?: (key: string, hash?: string) => void;
}) {
  if (options.step.kind !== "sign" || !options.step.transaction) throw new Error("Refresh the collection activation step.");
  const transaction = privyShowcaseTransaction(options.step.transaction, options.wallet);
  options.assertIdentity();
  await options.api("request", { key: options.step.key });
  try { options.assertIdentity(); }
  catch (error) { await options.api("rejected", { key: options.step.key }); throw error; }
  let submittedHash: string | undefined;
  try {
    const { hash } = await options.send(transaction, { address: options.wallet, uiOptions: { showWalletUIs: true, description: options.step.label, buttonText: "Approve collection setup" } });
    if (!/^0x[a-fA-F0-9]{64}$/.test(hash)) throw new Error("Check Privy for the submitted transaction hash before continuing.");
    submittedHash = hash;
    await options.api("submitted", { key: options.step.key, hash });
    return hash;
  } catch (error) {
    if (privyShowcaseRejected(error)) await options.api("rejected", { key: options.step.key });
    else options.onUncertain?.(options.step.key, submittedHash);
    throw error;
  }
}
