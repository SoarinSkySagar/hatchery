import { logTo } from '../agents/common';
import type { Forecast } from '../messages/schema';
import { act, confident, floor2, type Situation, type V2Deps } from './common';

/** Long on an up forecast, short on a down one. Notional = exposure x confidence, leverage = 1 + 2 x confidence (max 3). */
export async function perpsAct(deps: V2Deps, s: Situation, f: Forecast): Promise<void> {
  if (!confident(f)) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'low-confidence' }));
  const wantLong = f.direction === 1;
  const pos = await s.venue.position(s.node.evmAddress, s.asset);
  if (pos && pos.isLong === wantLong) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'holding' }));
  const leverage = floor2(Math.min(3, 1 + 2 * f.confidence));
  const margin = floor2(Math.min(s.E * f.confidence, s.E * f.confidence) / leverage);
  const affordable = Math.min(margin, floor2(s.remaining + s.cash));
  if (affordable < 0.5) {
    if (pos) await act(deps, s, { action: 'close', reason: 'flip-no-margin' }, () => s.venue.perpClose(s.ref, s.asset));
    return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'no-exposure' }));
  }
  await act(deps, s, { action: wantLong ? 'long' : 'short', margin: affordable, leverage }, async () => {
    if (pos) await s.venue.perpClose(s.ref, s.asset);
    const need = floor2(Math.max(0, affordable - s.cash));
    if (need > 0) await s.venue.draw(s.ref, need);
    return s.venue.perpOpen(s.ref, s.asset, wantLong, affordable, leverage);
  });
}
