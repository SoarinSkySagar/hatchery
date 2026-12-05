export const REP_MIN = 0.05;
export const REP_MAX = 20;

export function clampRep(x: number): number {
  if (!Number.isFinite(x)) return REP_MIN;
  return Math.min(REP_MAX, Math.max(REP_MIN, x));
}

/** Multiplicative weights on the epoch's return on allocated capital (spec 6.3). */
export function traderRep(rep: number, ret: number, eta = 2): number {
  return clampRep(rep * Math.exp(eta * (Number.isFinite(ret) ? ret : 0)));
}

/** Brier score of a forecast "direction with confidence" against whether the price went up. 0 is perfect. */
export function brier(direction: -1 | 1, confidence: number, up: boolean): number {
  const c = Math.min(1, Math.max(0, confidence));
  const pUp = 0.5 + (direction * c) / 2;
  return (pUp - (up ? 1 : 0)) ** 2;
}

/** A coin flip scores 0.25; better than that raises reputation, worse lowers it. */
export function forecastRep(rep: number, brierScore: number, eta = 2): number {
  return clampRep(rep * Math.exp(eta * (0.25 - brierScore)));
}
