/** Small, fast, seedable PRNG so evolution is reproducible in tests and demos. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Each parameter x (1 + u), u in [-0.2, 0.2], clamped to its bounds when it has some. */
export function mutate(genome: Record<string, number>, bounds: Record<string, [number, number]>, rng: () => number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(genome).sort()) {
    const u = (rng() * 2 - 1) * 0.2;
    let v = genome[k]! * (1 + u);
    const b = bounds[k];
    if (b) v = Math.min(b[1], Math.max(b[0], v));
    out[k] = Number(v.toFixed(6));
  }
  return out;
}
