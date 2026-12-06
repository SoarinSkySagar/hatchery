import type { Hex } from 'viem';
import { TRANSIENT } from './retry';
import { confirmOrResend, type ConfirmOptions } from './sepoliaFees';

/** What the pipeline needs from the chain for one sending account. */
export interface PipelineChain<R> {
  /** The account's next nonce, counting its pending transactions. */
  nonce(): Promise<number>;
  /**
   * Sign and broadcast `req` with this nonce; resolves with the hash once the node accepted it. `bump` > 0: a re-send
   * of a dropped transaction, its fees raised 25% per bump.
   */
  send(req: R, nonce: number, bump?: number): Promise<Hex>;
  /** The receipt within `ms` (0: look once): true success, false reverted, null none yet. */
  receipt(hash: Hex, ms: number): Promise<boolean | null>;
  /** The node still knows the transaction (eth_getTransactionByHash). */
  known(hash: Hex): Promise<boolean>;
}

export interface PipelineOptions {
  /** Transactions sent but not yet mined, at most (default 4). */
  maxInFlight?: number;
  /** Broadcast attempts per transaction on transient errors (default 6). */
  tries?: number;
  /** Receipt waits and re-sends of dropped transactions (confirmOrResend). */
  confirm?: ConfirmOptions;
  sleep?: (ms: number) => Promise<void>;
}

// network hiccups count as transient too: the send is retried after a nonce resync
const NETWORK = /fetch failed|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|connection reset|429|rate limit|too many requests|503|502/i;
const transient = (e: unknown) => {
  const s = `${String(e)} ${JSON.stringify((e as { details?: string })?.details ?? '')}`;
  return TRANSIENT.test(s) || NETWORK.test(s);
};

/**
 * Pipelined sends from one plain EOA (no EIP-7702 delegation, so the RPC accepts several pending transactions): each
 * transaction takes the next nonce and is broadcast without waiting for the previous receipt, with at most
 * `maxInFlight` sent and unmined. Nonce assignment and broadcast are serialized (fast); only the receipt waits overlap.
 * A failed broadcast never consumes a nonce: the local counter is dropped and re-read from the chain ('pending'), and
 * the send is retried. A transaction the node dropped is sent again with its nonce and bumped fees; one that reverts or
 * never lands rejects its own `submit` (the caller, for example the ENS queue, keeps the job and retries it later).
 */
export class NoncePipeline<R> {
  private next: number | undefined;
  private inFlight = 0;
  private waiting: (() => void)[] = [];
  private lock: Promise<unknown> = Promise.resolve();
  private readonly max: number;
  private readonly tries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly confirm: ConfirmOptions;

  constructor(private chain: PipelineChain<R>, opts: PipelineOptions = {}) {
    this.max = Math.max(1, opts.maxInFlight ?? 4);
    this.tries = Math.max(1, opts.tries ?? 6);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.confirm = opts.confirm ?? {};
  }

  /** Transactions sent and not yet mined. */
  get pending(): number {
    return this.inFlight;
  }

  /**
   * Send `req` and resolve with its hash once it is mined successfully. A transaction the node dropped is sent again
   * with the same nonce and bumped fees (confirmOrResend); one that reverts or never lands rejects.
   */
  async submit(req: R): Promise<Hex> {
    await this.acquire();
    try {
      const { hash, nonce } = await this.broadcast(req);
      try {
        return await confirmOrResend({
          receipt: (h, ms) => this.chain.receipt(h, ms),
          known: (h) => this.chain.known(h),
          resend: (bump) => this.serial(() => this.chain.send(req, nonce, bump)),
        }, hash, this.confirm);
      } catch (e) {
        if (!/reverted/.test(String(e))) this.next = undefined; // it may never land: re-read the nonce, fill the gap
        throw e;
      }
    } finally {
      this.release();
    }
  }

  private async broadcast(req: R): Promise<{ hash: Hex; nonce: number }> {
    let last: unknown;
    for (let i = 0; i < this.tries; i++) {
      try {
        return await this.serial(async () => {
          if (this.next === undefined) this.next = await this.chain.nonce();
          const n = this.next;
          const hash = await this.chain.send(req, n);
          this.next = n + 1;
          return { hash, nonce: n };
        });
      } catch (e) {
        last = e;
        this.next = undefined;
        if (!transient(e)) throw e;
        await this.sleep(1500 + i * 1500);
      }
    }
    throw last;
  }

  /** Nonce reads and broadcasts run one at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.catch(() => undefined).then(fn);
    this.lock = run;
    return run;
  }

  private async acquire(): Promise<void> {
    while (this.inFlight >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.inFlight++;
  }

  private release(): void {
    this.inFlight--;
    this.waiting.shift()?.();
  }
}
