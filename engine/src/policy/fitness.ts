const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Profit relative to the team's limit, clamped to [-1, 1]. */
export function pnlFitness(pnl: number, limit: number): number {
  if (!Number.isFinite(pnl) || !Number.isFinite(limit) || limit <= 0) return 0;
  return clamp(pnl / limit, -1, 1);
}

/** Lending-health score: 1.5+ is perfect, 1.1 is neutral, below 0.7 is the worst. */
export function healthFitness(minHealth: number): number {
  if (!Number.isFinite(minHealth)) return 0;
  return clamp(Number(((minHealth - 1.1) / 0.4).toFixed(6)), -1, 1); // rounded: 1.5 must score exactly 1
}
