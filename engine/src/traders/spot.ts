import { logTo } from '../agents/common';
import type { Forecast } from '../messages/schema';
import { act, buy, confident, floor2, type Situation, type V2Deps } from './common';

/** Buy or sell the asset after a forecast. Size = min(exposure, allowance) x confidence; a sell never exceeds holdings. */
export async function spotAct(deps: V2Deps, s: Situation, f: Forecast): Promise<void> {
  if (!confident(f)) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'low-confidence' }));
  if (f.direction === 1) {
    const usd = floor2(Math.min(s.E, s.remaining + s.cash) * f.confidence);
    if (usd <= 0.01) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'no-exposure' }));
    return act(deps, s, { action: 'buy', usd }, async () => (await buy(deps, s, usd)).tx);
  }
  const usd = floor2(Math.min(s.holdings, s.E * f.confidence));
  if (usd <= 0.01) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'nothing-to-sell' }));
  return act(deps, s, { action: 'sell', usd }, () => s.venue.spot(s.ref, 'sell', usd));
}
