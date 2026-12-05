import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { readEnv } from '../src/env';
import { hederaIO, makeVenue, sepoliaIO } from '../src/evm/venues';
import { MAX_LEVERAGE } from '../src/traders/common';
import { buildLiveCtx } from '../src/tree/ctx';

/**
 * usage: tsx scripts/reactivate-traders.ts [--reset-rho] [--rebaseline] <trader name>...
 * Undo a stop-loss that should not have happened (for example the V0 bug fixed on 2026-12-05): re-enable the trader in
 * the chain registry, restore its allowance up to its last limit, reset its stop-loss baseline to that capital and mark
 * it active. --reset-rho also restores the tree risk factor to 1 (false stops each cut it by 20 %).
 * --rebaseline sets every active trader's stop-loss baseline V0 to its capital after the last epoch (lastValue), clearing
 * baselines the old bug left too high.
 */
const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const venues = { hedera: makeVenue('hedera', hederaIO(env)), sepolia: makeVenue('sepolia', sepoliaIO(env)) };
const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
for (const name of names) {
  const tree = ctx.store.load()!;
  const n = tree.nodes[name];
  if (!n || n.role !== 'trader' || n.status !== 'stopped') { console.log(`${name}: not a stopped trader, skipped`); continue; }
  const venue = venues[n.venue ?? 'hedera'];
  const C = n.limit ?? 0;
  const lev = n.instrument === 'perps' ? MAX_LEVERAGE : 1;
  await venue.registerAgent(n.evmAddress, { maxPerSwapUsd: C, maxPerDayUsd: C * 2, maxLeverage: lev });
  const v = await venue.value(n.evmAddress);
  const held = v.usd - (v.parts.allowance ?? 0);
  const allowance = Math.max(0, Math.floor((C - held) * 100) / 100);
  await venue.allow(n.evmAddress, allowance);
  const capital = Math.round((held + allowance) * 100) / 100;
  n.status = 'active';
  n.capLeverage = lev;
  n.capUsd = C;
  n.lastValue = capital;
  if (n.risk) n.risk.V0 = capital;
  ctx.store.save(tree);
  await ctx.log({ agent: tree.root, kind: 'finding', ts: Math.floor(Date.now() / 1000), data: { check: 'reactivated', trader: name, capital, reason: 'false stop-loss (V0 not lowered on an allowance cut)' } });
  console.log(`${name}: active again, capital ${capital}`);
}
if (process.argv.includes('--rebaseline')) {
  const tree = ctx.store.load()!;
  for (const n of Object.values(tree.nodes)) {
    if (n.role !== 'trader' || n.status !== 'active' || !n.risk || n.lastValue === undefined) continue;
    if (Math.abs(n.risk.V0 - n.lastValue) > 0.01) console.log(`${n.name}: V0 ${n.risk.V0.toFixed(2)} -> ${n.lastValue}`);
    n.risk.V0 = n.lastValue;
  }
  ctx.store.save(tree);
}
if (process.argv.includes('--reset-rho')) {
  const tree = ctx.store.load()!;
  tree.risk = { rho: 1, cleanEpochs: 0 };
  ctx.store.save(tree);
  console.log('tree risk factor reset to 1');
}
ctx.close();
process.exit(0);
