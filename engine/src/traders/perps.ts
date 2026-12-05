import { logTo } from '../agents/common';
import type { Forecast } from '../messages/schema';
import { act, floor2, MAX_LEVERAGE, ready, shortfall, type Situation, type V2Deps } from './common';

/** Long on an up forecast, short on a down one. Notional = exposure x confidence, leverage = 1 + (max - 1) x confidence. */
export async function perpsAct(deps: V2Deps, s: Situation, f: Forecast): Promise<void> {
  if (!(await ready(deps, s, f))) return;
  const wantLong = f.direction === 1;
  const pos = await s.venue.position(s.node.evmAddress, s.asset);
  if (pos && pos.isLong === wantLong) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'holding' }));
  const leverage = floor2(Math.min(MAX_LEVERAGE, 1 + (MAX_LEVERAGE - 1) * f.confidence));
  const margin = floor2(Math.min(s.E * f.confidence, s.E * f.confidence) / leverage);
  // The chain caps margin opened per day; ask first instead of sending a transaction that is sure to revert.
  // An open position is kept when the cap is used up (closing it would leave the trader flat and unable to reopen).
  const dailyLeft = s.venue.perpDailyLeft ? await s.venue.perpDailyLeft(s.node.evmAddress).catch(() => null) : null;
  if (dailyLeft !== null && dailyLeft < 0.5) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'daily-cap', dailyLeft }));
  const affordable = Math.min(margin, floor2(s.remaining + s.cash), dailyLeft === null ? Infinity : floor2(dailyLeft));
  if (affordable < 0.5) {
    if (pos) await act(deps, s, { action: 'close', reason: 'flip-no-margin' }, () => s.venue.perpClose(s.ref, s.asset));
    return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'no-exposure' }));
  }
  await act(deps, s, { action: wantLong ? 'long' : 'short', margin: affordable, leverage }, async () => {
    if (pos) await s.venue.perpClose(s.ref, s.asset);
    const need = shortfall(affordable, s.cash);
    if (need > 0) await s.venue.draw(s.ref, need);
    return s.venue.perpOpen(s.ref, s.asset, wantLong, affordable, leverage);
  });
}
