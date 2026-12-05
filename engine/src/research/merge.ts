import type { Forecast } from '../messages/schema';

/** Reputation-weighted vote: sum(rep * direction * confidence) / sum(rep). A tie or an empty set is no signal (null). */
export function mergeForecasts(fs: { f: Forecast; rep: number }[]): Forecast | null {
  if (fs.length === 0) return null;
  const total = fs.reduce((s, x) => s + Math.max(0, x.rep), 0);
  if (total <= 0) return null;
  const score = fs.reduce((s, x) => s + Math.max(0, x.rep) * x.f.direction * x.f.confidence, 0) / total;
  if (Math.abs(score) < 1e-9) return null;
  const first = fs[0]!.f;
  return {
    kind: 'forecast', asset: first.asset, direction: score > 0 ? 1 : -1, confidence: Math.min(1, Math.abs(score)),
    horizon: 'epoch', topic: 'merged', sourceHashes: [...new Set(fs.flatMap((x) => x.f.sourceHashes))].slice(0, 10),
    by: 'intel', epoch: first.epoch, ts: first.ts,
  };
}
