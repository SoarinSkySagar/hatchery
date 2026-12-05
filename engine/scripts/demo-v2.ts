import { Runner } from '../src/agents/runner';
import { defaultRegistry } from '../src/blocks/registry';
import { readEnv } from '../src/env';
import { hederaIO, makeVenue, sepoliaIO } from '../src/evm/venues';
import { sleep } from '../src/hedera/client';
import { createLlm } from '../src/llm/client';
import { buildLiveCtx } from '../src/tree/ctx';
import { EnsQueue } from '../src/tree/ensQueue';

// usage: tsx scripts/demo-v2.ts <desk> [--skip-research]
// One live round of a desk: research -> intel -> desk -> traders, with real sources, a real model and real trades.
const desk = process.argv[2] ?? 'hbar-desk';
const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const llm = createLlm(
  { baseUrl: env.LLM_BASE_URL!, apiKey: env.LLM_API_KEY!, model: env.LLM_MODEL! },
  env.LLM_FALLBACK_API_KEY ? { baseUrl: env.LLM_FALLBACK_BASE_URL!, apiKey: env.LLM_FALLBACK_API_KEY, model: env.LLM_FALLBACK_MODEL! } : undefined,
);
const venues = { hedera: makeVenue('hedera', hederaIO(env)), sepolia: makeVenue('sepolia', sepoliaIO(env)) };
const ensQueue = new EnsQueue(new URL('../../data/ens-queue.json', import.meta.url).pathname);
const runner = new Runner(ctx, llm, defaultRegistry(), venues, ensQueue);
const N = (l: string) => `${l}.${desk}.${ctx.rootName}`;
const settle = () => sleep(9000); // mirror node lag
const tree = () => ctx.store.load()!;
const show = async (names: string[]) => {
  for (const n of names) {
    const node = tree().nodes[n];
    if (!node) continue;
    const msgs = await ctx.hedera.readMessages(node.topics.log, 0);
    console.log(`\n${n} (rep ${node.rep}, compute ${node.compute ?? '-'}):`);
    for (const m of msgs.slice(-6)) {
      const e = m.json as { kind: string; data: unknown };
      console.log('  ', e.kind, JSON.stringify(e.data).slice(0, 170));
    }
  }
};

if (!process.argv.includes('--skip-research')) {
  console.log('1 researchers read the news and social media');
  const researchers = Object.values(tree().nodes).filter((n) => n.role === 'researcher' && n.team === desk && n.status === 'active');
  for (const r of researchers) await runner.tick(r.name);
  await settle();
  // task nodes created by splits and debates run too
  const tasks = Object.values(tree().nodes).filter((n) => n.role === 'researcher' && n.durable === false && n.team === desk && n.status === 'active');
  for (const r of tasks) await runner.tick(r.name);
  await settle();
}
console.log('2 intel merges, desk briefs');
await runner.tick(`intel.${desk}.${ctx.rootName}`);
await settle();
await runner.tick(`${desk}.${ctx.rootName}`);
await settle();
console.log('3 traders act');
for (const t of ['spot', 'perps', 'buyer'].filter((x) => tree().nodes[N(x)])) await runner.tick(N(t));
await settle();

const t = tree();
console.log('\nresearch nodes:', Object.values(t.nodes).filter((n) => n.team === desk && ['researcher', 'debater'].includes(n.role)).map((n) => `${n.label}${n.durable === false ? '*' : ''}(d${n.depth})`).join(' '));
await show([`news.intel.${desk}.${ctx.rootName}`, `social.intel.${desk}.${ctx.rootName}`, `${desk}.${ctx.rootName}`, N('spot'), N('perps'), N('buyer')]);
const spec = (t.desks as Record<string, { asset: 'ETH' | 'HBAR' }>)[desk]!;
for (const i of ['spot', 'perps', 'buyer'].filter((x) => t.nodes[N(x)])) {
  const n = t.nodes[N(i)]!;
  const v = await venues[n.venue ?? 'hedera'].value(n.evmAddress);
  const pos = i === 'perps' ? await venues.hedera.position(n.evmAddress, spec.asset) : null;
  console.log(`${i}: value $${v.usd.toFixed(2)} parts ${JSON.stringify(v.parts)} position ${JSON.stringify(pos)} orders ${JSON.stringify(n.orders ?? [])}`);
}
if (process.argv.includes('--names')) {
  console.log(`\nregistering ENS names for ${ensQueue.size()} short-lived agents ...`);
  while (ensQueue.size() > 0) { const r = await ensQueue.drain(ctx.ens, ctx.ensOwner, 4); console.log('  ', JSON.stringify(r), 'left', ensQueue.size()); if (r.done === 0) break; }
}
ctx.close();
