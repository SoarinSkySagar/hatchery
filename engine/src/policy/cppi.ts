import type { RiskState } from '../tree/types';

/**
 * How much a trader may put at risk right now (spec 6.2):
 * - in a loss:      mLoss * (V - F)
 * - at break-even:  mBase * (V - F)
 * - in profit:      mBase * (V0 - F) + mRisk * k * (V - V0)   (only part of the profit is risked, with more leverage)
 * all scaled by the tree risk factor rho; F = (1 - s) * V0. Never negative.
 */
export function exposure(r: RiskState, V: number, rho: number): number {
  const F = (1 - r.s) * r.V0;
  let e: number;
  if (V < r.V0) e = r.mLoss * (V - F);
  else if (V === r.V0) e = r.mBase * (V - F);
  else e = r.mBase * (r.V0 - F) + r.mRisk * r.k * (V - r.V0);
  const out = e * Math.min(1, Math.max(0, rho));
  return Number.isFinite(out) ? Math.max(0, out) : 0;
}

/** Stop-loss at the floor; take-profit only when the trader has one. A trader never funded (V0 = 0) has neither. */
export function stopCheck(r: RiskState, V: number): 'stop' | 'take-profit' | null {
  if (!(r.V0 > 0)) return null;
  if (V <= (1 - r.s) * r.V0) return 'stop';
  if (r.t !== undefined && V >= (1 + r.t) * r.V0) return 'take-profit';
  return null;
}
