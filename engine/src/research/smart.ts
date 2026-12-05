import { createHash } from 'node:crypto';
import { Forecast } from '../messages/schema';
import type { EngineCtx } from '../tree/ports';
import { ancestorWithRole, signerNameFor } from '../tree/taskNodes';
import { smartReading, type HoldingRead } from './smartMoney';

export interface SmartDeps {
  ctx: EngineCtx;
  epoch: number;
  smart: { holdings(coin: 'ETH' | 'HBAR'): Promise<HoldingRead[]> };
}

const now = () => Math.floor(Date.now() / 1000);
const alive = (ctx: EngineCtx, name: string) => ctx.store.load()?.nodes[name]?.status === 'active';

/**
 * The smart-money researcher: what the accounts winning right now hold and trade in the desk's coin, as a forecast.
 * No model call (the reading is arithmetic, so it spends no compute); scored like every researcher. Account addresses
 * stay inside: the forecast carries hashes, the log only counts.
 */
export async function smartTick(deps: SmartDeps, name: string): Promise<Forecast | null> {
  const { ctx } = deps;
  const t0 = ctx.store.load()!;
  const node = t0.nodes[name];
  const spec = t0.desks?.[node?.team ?? ''] as { asset: 'ETH' | 'HBAR' } | undefined;
  if (!node || node.status !== 'active' || !spec) return null;
  const holders = await deps.smart.holdings(spec.asset);
  const r = smartReading(holders);
  if (!r || !alive(ctx, name)) return null;
  const forecast = Forecast.parse({
    kind: 'forecast', asset: spec.asset, direction: r.direction, confidence: Math.round(r.confidence * 10_000) / 10_000, horizon: 'epoch',
    topic: 'smart money', sourceHashes: holders.slice(0, 10).map((h) => createHash('sha256').update(`${h.address}:${spec.asset}:${h.size}`).digest('hex')),
    by: name, epoch: deps.epoch, ts: now(),
  });
  const t = ctx.store.load()!;
  const me = t.nodes[name]!;
  const intel = ancestorWithRole(t, me, 'intel');
  if (intel) {
    const key = ctx.store.keys.get(signerNameFor(t, me));
    if (intel.topics.reports) await ctx.hedera.postMessage(intel.topics.reports, key, forecast);
    if (intel.topics.peers) await ctx.hedera.postMessage(intel.topics.peers, key, forecast);
  }
  await ctx.log({ agent: name, kind: 'report', ts: now(), data: { topic: forecast.topic, direction: forecast.direction, confidence: forecast.confidence, sources: forecast.sourceHashes.length, accounts: r.n, net: Math.round(r.net * 1000) / 1000 } });
  return forecast;
}
