import { createPublicClient, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { Root } from '../src/agents/root';
import { defaultRegistry } from '../src/blocks/registry';
import { readEnv } from '../src/env';
import { createFleet } from '../src/evm/fleet';
import { mulberry32 } from '../src/policy/mutate';
import { loadStack } from '../src/stack/load';
import { buildLiveCtx } from '../src/tree/ctx';
import { initRoot, spawnTeam } from '../src/tree/spawn';

const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const registry = defaultRegistry();
const stack = (team: string, limit: number, venue: string) => loadStack(`
team: ${team}
utility: { block: noop-utility, every: 5m, params: {} }
trader: { block: noop-trader, params: {}, prompt: "hold", maxTrade: 10 }
limit: ${limit}
venue: ${venue}
score: pnl
genome: { aggression: 0.5, patience: 10 }
genomeBounds: { aggression: [0, 0.9] }
`, registry);

await initRoot(ctx, 300);
const liveTeam = (t: string) => ctx.store.load()!.nodes[`${t}.${ctx.rootName}`]?.status === 'active';
for (const [t, venue] of [['win', 'hedera'], ['lose', 'sepolia']] as const) {
  if (!liveTeam(t)) { console.log('spawning', t, venue); await spawnTeam(stack(t, 60, venue), ctx); }
}

// Static scores stand in for a job's real scorer: demo is middling, win is great, lose is a loser
const scores: Record<string, number> = { demo: 0.1, win: 0.8, lose: -0.6 };
const root = new Root(ctx, { scorers: { pnl: async (team) => scores[team] ?? 0.2 }, rng: mulberry32(42) });

const show = (s: unknown) => console.log(JSON.stringify(s));
console.log('--- epoch 1'); show(await root.runEpoch());
console.log('--- epoch 2'); show(await root.runEpoch());

const tree = ctx.store.load()!;
const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL!) });
const lose = tree.nodes[`trader.lose.${ctx.rootName}`]!;
const fleet = createFleet({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: env.SEPOLIA_ROOT_KEY as Hex });
console.log('lose status:', lose.status, '| fleet active:', await fleet.isActive(lose.sepoliaAddress!));
console.log('lose ENS role:', JSON.stringify(await pub.getEnsText({ name: `lose.${ctx.rootName}`, key: 'role' }).catch(() => null)));
const kids = Object.values(tree.nodes).filter((n) => n.role === 'lead' && n.generation > 0);
for (const k of kids) console.log('child', k.name, 'gen', k.generation, 'parent-team:', await pub.getEnsText({ name: k.name, key: 'hatchery.parent-team' }), 'genome', JSON.stringify(tree.stacks![k.team!]!.genome));
const traders = Object.values(tree.nodes).filter((n) => n.role === 'trader' && n.status === 'active');
console.log('limits:', traders.map((t) => `${t.team}=${t.limit}`).join(' '), '| total', traders.reduce((s, t) => s + t.limit, 0));
ctx.close();
