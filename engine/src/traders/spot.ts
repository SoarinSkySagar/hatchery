import { logTo } from '../agents/common';
import type { Forecast } from '../messages/schema';
import { act, buy, fitDaily, floor2, MIN_TRADE_USD, ready, type Situation, type V2Deps } from './common';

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
    const want = floor2(Math.min(target - s.holdings, s.maxTrade, s.remaining + s.cash));
    const usd = fitDaily(s, 'buy', want);
    if (usd < MIN_TRADE_USD) return void (await none(s.holdings >= target ? 'at-target' : want >= MIN_TRADE_USD ? 'daily-cap' : 'too-small'));
    return act(deps, s, { action: 'buy', usd }, async () => (await buy(deps, s, usd)).tx);
  }
  const want = floor2(Math.min(s.holdings, s.E * f.confidence, s.maxTrade));
  const usd = fitDaily(s, 'sell', want);
  if (usd < MIN_TRADE_USD) return void (await none(want >= MIN_TRADE_USD ? 'daily-cap' : 'nothing-to-sell'));
  return act(deps, s, { action: 'sell', usd }, () => s.venue.spot(s.ref, 'sell', usd));
}
