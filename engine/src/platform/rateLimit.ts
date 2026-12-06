/**
 * A fixed-window counter per key (the client IP), in memory: `limit` hits per `windowMs`. Enough for one platform
 * process; a restart forgets the counts.
 */
export class RateLimiter {
  private hits = new Map<string, { start: number; count: number }>();

  constructor(
    private limit: number,
    private windowMs: number,
    private now: () => number = Date.now,
    /** Keys kept at most; past it, finished windows are dropped first, then the oldest. */
    private maxKeys = 50_000,
  ) {}

  /** Counts a hit; false when the key is over its limit in the current window. */
  hit(key: string): boolean {
    const now = this.now();
    let w = this.hits.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.hits.delete(key);
      if (this.hits.size >= this.maxKeys) this.prune(now);
      w = { start: now, count: 0 };
      this.hits.set(key, w);
    }
    w.count++;
    return w.count <= this.limit;
  }

  private prune(now: number) {
    for (const [k, w] of this.hits) if (now - w.start >= this.windowMs) this.hits.delete(k);
    while (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
  }
}

/** Per-IP limits of the platform routes: [hits, window ms]. */
export interface RateLimits {
  nonce: [number, number];
  verify: [number, number];
  signup: [number, number];
  withdraw: [number, number];
  /** ENS search and name lookups (shared). */
  search: [number, number];
  /** Desk start, pause and resume (shared). */
  desks: [number, number];
}
export const DEFAULT_RATE_LIMITS: RateLimits = { nonce: [20, 60_000], verify: [10, 60_000], signup: [3, 3_600_000], withdraw: [10, 3_600_000], search: [60, 60_000], desks: [20, 3_600_000] };
