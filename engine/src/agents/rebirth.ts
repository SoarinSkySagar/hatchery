import { mulberry32 } from '../policy/mutate';
import { floor2, MAX_LEVERAGE } from '../traders/common';
import { mutateTrader, seedFor } from '../tree/evolve';
import type { EngineCtx } from '../tree/ports';
import type { Tree } from '../tree/types';
import type { Venues } from './warden';

/**
 * Rebirth a cut trader in place (slot rebirth, spec 4): close its perp position, sell its asset holdings, keep the
 * cash with it, and start generation n+1 with a mutated genome and a fresh trial. A stopped trader is also
 * re-registered on the venue. Chain calls come first; the node in `tree` (the caller's copy, which the caller saves)
 * is changed only once they all succeeded, so a failure leaves it as it was.
 */
export async function rebirthTrader(
  ctx: EngineCtx,
  venues: Venues,
  tree: Tree,
  name: string,
  o: { epoch: number; nowSec: number; stopped: boolean; deskMinConf: number; feeUsd?: number },
): Promise<{ generation: number; genome: Record<string, number>; parent: string; capital: number }> {
  const n = tree.nodes[name]!;
  const venue = venues[n.venue ?? 'hedera'];
  const ref = { key: ctx.store.keys.get(name).toStringRaw(), address: n.evmAddress, account: n.hederaAccountId };
  const asset = (tree.desks?.[n.team ?? ''] as { asset: 'ETH' | 'HBAR' } | undefined)?.asset ?? 'HBAR';
  if (n.instrument === 'perps' && (await venue.position(n.evmAddress, asset))) await venue.perpClose(ref, asset);
  const before = await venue.value(n.evmAddress);
  // the fee float stays: selling it would turn fee money into trading capital (the epoch tops it up again)
  const held = asset === 'HBAR' ? Math.max(0, (before.parts.hbar ?? 0) - (o.feeUsd ?? 0)) : (before.parts.eth ?? 0);
  if (held > 0.01) await venue.spot(ref, 'sell', floor2(held));
  const lev = n.instrument === 'perps' ? MAX_LEVERAGE : 1;
  if (o.stopped) {
    const cap = n.capUsd ?? n.limit ?? 0;
    await venue.registerAgent(n.evmAddress, { maxPerSwapUsd: cap, maxPerDayUsd: cap * 2, maxLeverage: lev });
  }
  const capital = Math.round((await venue.value(n.evmAddress)).usd * 100) / 100;

  const { genome, parent } = mutateTrader(tree, n, o.deskMinConf, mulberry32(seedFor(name, o.epoch)));
  Object.assign(n, {
    generation: (n.generation ?? 0) + 1, genome, rep: o.stopped ? 0.5 : 1, score: 1, lowRepEpochs: 0,
    bornEpoch: o.epoch, bornAt: o.nowSec, lastActiveAt: o.nowSec, lastValue: capital, orders: [], status: 'active' as const,
  });
  if (o.stopped) n.capLeverage = lev;
  if (n.risk) n.risk.V0 = capital;
  return { generation: n.generation, genome, parent, capital };
}
