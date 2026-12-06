import { hexToBigInt, parseGwei, type Hex, type PublicClient } from 'viem';
import { sepolia as viemSepolia } from 'viem/chains';
import { readEnv } from '../env';

/**
 * Sepolia fees and dropped transactions. Public RPCs (publicnode) report eth_gasPrice / eth_maxPriorityFeePerGas as
 * 0 gwei, so viem's estimate can be underpriced and a transaction may sit unmined until the node drops it. Every
 * Sepolia send therefore prices at least SEPOLIA_MIN_PRIORITY_GWEI (default 1.5) of priority fee and a max fee of at
 * least 2x the base fee plus that priority; and a send whose receipt does not come is checked: still known to the node
 * means keep waiting (bounded), unknown means dropped, and the same call is sent again with the same nonce and fees
 * bumped 25% per attempt, a few times, before giving up with a clear error.
 */

const DEFAULT_MIN_PRIORITY_GWEI = '1.5';

let fileEnv: Record<string, string | undefined> | undefined;
/** The process environment, then .env (as readEnv merges them); read once. */
const settings = () => {
  if (!fileEnv) {
    try { fileEnv = readEnv(); } catch { fileEnv = process.env; }
  }
  return fileEnv;
};

/** The priority-fee floor in wei (SEPOLIA_MIN_PRIORITY_GWEI, default 1.5 gwei). */
export function minPriorityWei(env: Record<string, string | undefined> = settings()): bigint {
  const v = env.SEPOLIA_MIN_PRIORITY_GWEI?.trim();
  const n = v ? Number(v) : NaN;
  return parseGwei(Number.isFinite(n) && n >= 0 ? String(n) : DEFAULT_MIN_PRIORITY_GWEI);
}

export interface Fees {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

/** EIP-1559 fees never under the floor: priority = max(estimate, floor), max fee = 2 x base fee + priority. */
export function flooredFees(baseFee: bigint, estimatedPriority: bigint, minPriority: bigint): Fees {
  const maxPriorityFeePerGas = estimatedPriority > minPriority ? estimatedPriority : minPriority;
  return { maxPriorityFeePerGas, maxFeePerGas: 2n * baseFee + maxPriorityFeePerGas };
}

/** Fees raised by 25% (rounded up) `times` times: a re-send always outbids the dropped one. */
export function bumpFees(f: Fees, times: number): Fees {
  const up = (x: bigint) => (x * 125n + 99n) / 100n;
  let out = { ...f };
  for (let i = 0; i < times; i++) out = { maxFeePerGas: up(out.maxFeePerGas), maxPriorityFeePerGas: up(out.maxPriorityFeePerGas) };
  return out;
}

/** Sepolia for every sending client: viem's chain with the floored fee estimate. */
export const sepolia = {
  ...viemSepolia,
  fees: {
    async estimateFeesPerGas({ block, client, request, type }: { block?: { baseFeePerGas?: bigint | null }; client: { request: (a: { method: string }) => Promise<unknown> }; request?: { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }; type: string }) {
      if (type !== 'eip1559' || typeof block?.baseFeePerGas !== 'bigint') return null; // viem's own path
      let est = 0n;
      try {
        est = hexToBigInt((await client.request({ method: 'eth_maxPriorityFeePerGas' })) as Hex);
      } catch { /* not supported: the floor */ }
      const f = flooredFees(block.baseFeePerGas, request?.maxPriorityFeePerGas ?? est, minPriorityWei());
      return request?.maxFeePerGas && request.maxFeePerGas > f.maxFeePerGas ? { ...f, maxFeePerGas: request.maxFeePerGas } : f;
    },
  },
} as unknown as typeof viemSepolia;

/** Current floored fees (for a re-send, before the bump). */
export async function currentFees(pub: Pick<PublicClient, 'getBlock' | 'request'>): Promise<Fees> {
  const block = await pub.getBlock({});
  let est = 0n;
  try {
    est = hexToBigInt((await pub.request({ method: 'eth_maxPriorityFeePerGas' } as never)) as Hex);
  } catch { /* the floor */ }
  return flooredFees(block.baseFeePerGas ?? 0n, est, minPriorityWei());
}

export class RevertedTxError extends Error {
  constructor(readonly hash: Hex) {
    super(`transaction reverted: ${hash}`);
  }
}
export class DroppedTxError extends Error {}

export interface ConfirmPort {
  /** The receipt within `ms` (0: look once): true success, false reverted, null none yet. */
  receipt(hash: Hex, ms: number): Promise<boolean | null>;
  /** The node still knows the transaction (eth_getTransactionByHash is not null). */
  known(hash: Hex): Promise<boolean>;
  /** Send the same call again with the same nonce and the fees bumped `bump` times. */
  resend(bump: number): Promise<Hex>;
}

export interface ConfirmOptions {
  /** One receipt wait (default 60 s). */
  waitMs?: number;
  /** Receipt waits while the node still has the transaction, at most (default 5: about 5 min). */
  maxWaits?: number;
  /** Re-sends of a dropped transaction, at most (default 3). */
  maxResends?: number;
}

/**
 * Wait for `first` to be mined; re-send it (same nonce, bumped fees) when the node dropped it. Resolves with the hash
 * that was mined; rejects with RevertedTxError on a revert, DroppedTxError after the last re-send was dropped too, or
 * an Error when it stays pending past the waits.
 */
export async function confirmOrResend(port: ConfirmPort, first: Hex, o: ConfirmOptions = {}): Promise<Hex> {
  const waitMs = o.waitMs ?? 60_000;
  const maxWaits = o.maxWaits ?? 5;
  const maxResends = o.maxResends ?? 3;
  const hashes: Hex[] = [first];
  let waits = 0;
  // an earlier send may have landed after all (the node had only lost sight of it)
  const landed = async (): Promise<Hex | null> => {
    for (const h of hashes) {
      const r = await port.receipt(h, 0).catch(() => null);
      if (r === false) throw new RevertedTxError(h);
      if (r) return h;
    }
    return null;
  };
  for (;;) {
    const h = hashes[hashes.length - 1]!;
    const r = await port.receipt(h, waitMs).catch(() => null);
    if (r === false) throw new RevertedTxError(h);
    if (r) return h;
    const early = hashes.length > 1 ? await landed() : null;
    if (early) return early;
    if (await port.known(h).catch(() => true)) {
      if (++waits >= maxWaits) throw new Error(`Sepolia transaction ${h} still pending after ${Math.round((waits * waitMs) / 1000)} s`);
      continue;
    }
    if (hashes.length > maxResends) {
      throw new DroppedTxError(`Sepolia transaction dropped by the node ${hashes.length} times (last ${h}); not sent again`);
    }
    try {
      hashes.push(await port.resend(hashes.length));
    } catch (e) {
      const late = await landed();
      if (late) return late;
      throw e;
    }
    waits = 0;
  }
}

/** The live ConfirmPort reads for a Sepolia public client. */
export function liveReceipts(pub: Pick<PublicClient, 'getTransactionReceipt' | 'waitForTransactionReceipt' | 'getTransaction'>) {
  return {
    async receipt(hash: Hex, ms: number): Promise<boolean | null> {
      const now = await pub.getTransactionReceipt({ hash }).catch(() => null);
      if (now) return now.status === 'success';
      if (ms <= 0) return null;
      let replaced: string | undefined;
      try {
        const r = await pub.waitForTransactionReceipt({ hash, timeout: ms, onReplaced: (x) => { replaced = x.reason; } });
        // a different call took this nonce (a stale nonce read): this one never ran
        if (replaced && replaced !== 'repriced') throw new Error(`transaction ${hash} was ${replaced}`);
        return r.status === 'success';
      } catch (e) {
        if (/was (replaced|cancelled)/.test(String(e))) throw e;
        return null; // timed out
      }
    },
    known: async (hash: Hex) => (await pub.getTransaction({ hash }).catch(() => null)) !== null,
  };
}
