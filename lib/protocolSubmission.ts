import { isAddress, type Address, type Hash, type Hex } from "viem";

export type PendingProtocolRequest = { from: Address; to: Address; data: Hex; value: string; nonce?: number; hash?: Hash };

export function readProtocolRequest(raw: string | null): PendingProtocolRequest | null {
  if (!raw || raw.length > 65_536) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingProtocolRequest>;
    if (!value || !isAddress(value.from ?? "") || !isAddress(value.to ?? "") || !/^0x(?:[a-fA-F0-9]{2})*$/.test(value.data ?? "") || !/^\d{1,78}$/.test(value.value ?? "") || (value.hash !== undefined && !/^0x[a-fA-F0-9]{64}$/.test(value.hash))) return null;
    if (value.nonce !== undefined && (!Number.isSafeInteger(value.nonce) || value.nonce < 0)) return null;
    return value as PendingProtocolRequest;
  } catch { return null; }
}

export function walletRejected(cause: unknown): boolean {
  const seen = new Set<unknown>();
  while (cause && typeof cause === "object" && !seen.has(cause)) {
    seen.add(cause);
    const error = cause as { code?: unknown; name?: unknown; cause?: unknown };
    if (error.code === 4001 || error.code === "user_rejected_request" || error.name === "UserRejectedRequestError") return true;
    cause = error.cause;
  }
  return false;
}

/** Time out reads, never a signing/broadcast operation that might finish later. */
export async function boundedRead<T>(work: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Arc RPC request timed out.")), timeout); })]);
  } finally { clearTimeout(timer); }
}

export function matchesProtocolRequest(request: PendingProtocolRequest, transaction: { from: string; to: string | null; input: string; value: bigint }) {
  return transaction.from.toLowerCase() === request.from.toLowerCase() && transaction.to?.toLowerCase() === request.to.toLowerCase() && transaction.input.toLowerCase() === request.data.toLowerCase() && transaction.value === BigInt(request.value);
}
