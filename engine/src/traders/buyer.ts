import { logTo, treeOf } from '../agents/common';
import type { Forecast } from '../messages/schema';
import { act, buy, fitDaily, floor2, MIN_TRADE_USD, ready, situation, type Situation, type V2Deps } from './common';

/** On a forecast, queue a conditional order: buy 1 % below the price on an up call, sell 1 % above on a down call. */
export async function buyerPlace(deps: V2Deps, s: Situation, f: Forecast): Promise<void> {
  if (!(await ready(deps, s, f))) return;
  const tree = treeOf(deps);
  // Orders are sized like the spot trader's: only the gap to the target, and never more than 1 % of the venue depth
  const usd = f.direction === 1
    ? floor2(Math.min(Math.min(s.E, s.remaining + s.cash + s.holdings) * f.confidence - s.holdings, s.maxTrade, s.remaining + s.cash))
    : floor2(Math.min(s.holdings, s.E * f.confidence, s.maxTrade));
  if (usd < MIN_TRADE_USD) return void (await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'no-exposure' }));
  const order = { side: f.direction === 1 ? ('buy' as const) : ('sell' as const), trigger: s.price * (f.direction === 1 ? 0.99 : 1.01), usd, expires: tree.epoch + 1 };
  const t = deps.ctx.store.load()!;
  t.nodes[s.node.name]!.orders = [...(t.nodes[s.node.name]!.orders ?? []).filter((o) => o.side !== order.side), order];
  deps.ctx.store.save(t);
  await logTo(deps, s.node.name, 'decision', { action: 'order', ...order });
}

/** Fire every queued order whose price has been reached; drop expired ones. Runs on every tick. */
export async function buyerFill(deps: V2Deps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const orders = tree.nodes[name]?.orders ?? [];
  if (orders.length === 0) return;
  const keep = orders.filter((o) => o.expires >= tree.epoch);
  const s = await situation(deps, name);
  const left: typeof keep = [];
  for (const o of keep) {
    const hit = s && (o.side === 'buy' ? s.price <= o.trigger : s.price >= o.trigger);
    if (!hit || !s) { left.push(o); continue; }
    const want = floor2(Math.min(o.usd, s.maxTrade, o.side === 'buy' ? s.E : Math.min(s.holdings, s.E)));
    if (want < MIN_TRADE_USD) continue;
    const usd = fitDaily(s, o.side, want);
    if (usd < MIN_TRADE_USD) { left.push(o); continue; } // over the daily cap: keep the order, it may fit after UTC midnight
    await act(deps, s, { action: o.side, usd, trigger: o.trigger, price: s.price, via: 'conditional-order' }, async () =>
      o.side === 'buy' ? (await buy(deps, s, usd)).tx : s.venue.spot(s.ref, 'sell', usd));
  }
  const t = deps.ctx.store.load()!;
  t.nodes[name]!.orders = left;
  deps.ctx.store.save(t);
}
