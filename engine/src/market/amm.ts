/**
 * The trade that moves a constant-product pool (virtual reserves `base`, `quote`; price = quote / base) to `target`.
 * `fee` is the pool fee as a fraction; the input is grossed up so the price lands on target after the fee.
 * Returns null when the pool is already within `tolerance` of the target.
 */
export function rebalanceTrade(
  poolPrice: number,
  target: number,
  pool: { base: number; quote: number },
  tolerance = 0.003,
  fee = 0.003,
): { side: 'buy-base' | 'sell-base'; amountIn: number } | null {
  if (!(poolPrice > 0 && target > 0 && pool.base > 0 && pool.quote > 0)) return null;
  if (Math.abs(target / poolPrice - 1) <= tolerance) return null;
  const k = pool.base * pool.quote;
  if (target > poolPrice) {
    const quoteAfter = Math.sqrt(k * target);
    return { side: 'buy-base', amountIn: (quoteAfter - pool.quote) / (1 - fee) };
  }
  const baseAfter = Math.sqrt(k / target);
  return { side: 'sell-base', amountIn: (baseAfter - pool.base) / (1 - fee) };
}
