import { logTo } from '../agents/common';
import type { Forecast } from '../messages/schema';
import { act, buy, floor2, MIN_TRADE_USD, ready, type Situation, type V2Deps } from './common';

/**
 * Move toward a target position instead of trading on every brief. On an up call the target is exposure x confidence
 * and only the gap is bought; on a down call holdings are reduced by at most exposure x confidence per brief.
 * One trade is never more than 1 % of the venue depth.
 */
export async function spotAct(deps: V2Deps, s: Situation, f: Forecast): Promise<void> {
  if (!(await ready(deps, s, f))) return;
  const none = (reason: string) => logTo(deps, s.node.name, 'decision', { action: 'none', reason });
  if (f.direction === 1) {
    const target = Math.min(s.E, s.remaining + s.cash + s.holdings) * f.confidence;
    const usd = floor2(Math.min(target - s.holdings, s.maxTrade, s.remaining + s.cash));
    if (usd < MIN_TRADE_USD) return void (await none(s.holdings >= target ? 'at-target' : 'too-small'));
    return act(deps, s, { action: 'buy', usd }, async () => (await buy(deps, s, usd)).tx);
  }
  const usd = floor2(Math.min(s.holdings, s.E * f.confidence, s.maxTrade));
  if (usd < MIN_TRADE_USD) return void (await none('nothing-to-sell'));
  return act(deps, s, { action: 'sell', usd }, () => s.venue.spot(s.ref, 'sell', usd));
}
