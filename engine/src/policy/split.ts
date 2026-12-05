/**
 * Split an amount (money or compute) among children: each gets a floor, the rest goes in proportion to reputation,
 * the leftover unit goes to the most reputable child. Whole numbers, never negative, sums exactly to floor(amount).
 */
export function splitByReputation(children: { id: string; rep: number }[], amountIn: number, floorIn: number): Record<string, number> {
  const out: Record<string, number> = {};
  const n = children.length;
  if (n === 0) return out;
  const amount = Math.max(0, Math.floor(Number.isFinite(amountIn) ? amountIn : 0));
  const reps = children.map((c) => (Number.isFinite(c.rep) && c.rep > 0 ? c.rep : 0));
  const total = reps.reduce((a, b) => a + b, 0);
  const floorEach = Math.min(Math.max(0, Math.floor(floorIn)), Math.floor(amount / n));
  const rest = amount - floorEach * n;
  children.forEach((c, i) => {
    out[c.id] = floorEach + (total > 0 ? Math.floor((rest * reps[i]!) / total) : Math.floor(rest / n));
  });
  const given = Object.values(out).reduce((a, b) => a + b, 0);
  const best = children.reduce((a, b, i) => (reps[i]! > reps[children.indexOf(a)]! || (reps[i] === reps[children.indexOf(a)] && b.id < a.id) ? b : a));
  out[best.id]! += amount - given;
  return out;
}
