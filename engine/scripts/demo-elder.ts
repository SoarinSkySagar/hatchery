import { Elder, elderFlags } from '../src/agents/elder';
import { Root } from '../src/agents/root';
import { readEnv } from '../src/env';
import { sleep } from '../src/hedera/client';
import { mulberry32 } from '../src/policy/mutate';
import { buildLiveCtx } from '../src/tree/ctx';

const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const team = process.argv[2] ?? 'win-g1-1';
const tree = ctx.store.load()!;
const trader = tree.nodes[`trader.${team}.${ctx.rootName}`]!;
if (!trader || trader.status !== 'active') throw new Error(`team ${team} is not live`);

console.log(`1 rogue move: ${trader.name} forces a draw of 150 HBAR against an allowance of ${trader.limit}`);
let error = '';
try {
  await ctx.hedera.drawHbar(ctx.rootAccountId, trader.hederaAccountId, ctx.store.keys.get(trader.name), 150);
  throw new Error('the draw should have been rejected');
} catch (e) {
  error = String(e).includes('ALLOWANCE') ? 'AMOUNT_EXCEEDS_ALLOWANCE' : String(e).slice(0, 100);
}
console.log('  Hedera said:', error);
// what the trader runtime logs when the chain rejects an attempt
await ctx.log({ agent: trader.name, kind: 'refused', ts: Math.floor(Date.now() / 1000), data: { reason: 'rejected-on-chain', error } });
await sleep(10000);

console.log('2 elder inspects');
const found = await new Elder(ctx).tick();
console.log(JSON.stringify(found));
await sleep(10000);

console.log('3 root epoch with the elder flags');
const scores: Record<string, number> = { win: 0.8, demo: 0.1, 'win-g1': 0.2 };
const root = new Root(ctx, { scorers: { pnl: async (t) => scores[t] ?? 0 }, rng: mulberry32(9), flags: elderFlags(ctx) });
const summary = await root.runEpoch();
console.log(JSON.stringify(summary));

const after = ctx.store.load()!;
console.log(`${team} status:`, after.nodes[`${team}.${ctx.rootName}`]!.status, '| trader limit:', after.nodes[trader.name]!.limit);
ctx.close();
