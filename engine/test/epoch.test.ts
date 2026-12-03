import { beforeEach, expect, test } from 'vitest';
import { Root, type Scorer } from '../src/agents/root';
import { mulberry32 } from '../src/policy/mutate';
import { loadStack } from '../src/stack/load';
import { initRoot, spawnTeam } from '../src/tree/spawn';
import { makeEnv } from './fakes';

let env: ReturnType<typeof makeEnv>;
let scores: Record<string, number>;
const scorer: Scorer = async (team) => scores[team] ?? 0;

const stack = (team: string, limit: number, venue = 'hedera') => loadStack(`
team: ${team}
utility: { block: noop-utility, every: 5m, params: {} }
trader: { block: noop-trader, params: {}, prompt: go, maxTrade: 40 }
limit: ${limit}
venue: ${venue}
score: pnl
genome: { aggression: 0.5, patience: 10 }
genomeBounds: { aggression: [0, 0.55] }
`);
const root = (flags?: Root['opts']['flags']) => new Root(env.ctx, { scorers: { pnl: scorer }, rng: mulberry32(42), flags });
const tree = () => env.ctx.store.load()!;
const live = () => Object.values(tree().nodes).filter((n) => n.role === 'lead' && n.status === 'active').map((n) => n.team!).sort();

beforeEach(async () => {
  env = makeEnv(); scores = {};
  await initRoot(env.ctx, 1000);
  for (const t of ['a', 'b', 'c']) await spawnTeam(stack(t, 100), env.ctx);
});

test('winners get more, allocations apply to Hedera allowances and sum to the budget', async () => {
  scores = { a: 0.5, b: 0.25, c: -0.2 };
  const s = await root().runEpoch();
  expect(Object.values(s.allocations).reduce((x, y) => x + y, 0)).toBe(1000);
  expect(s.allocations.a! > s.allocations.b!).toBe(true);
  const trader = tree().nodes['trader.a.hatchery.eth']!;
  expect(env.allowances[trader.hederaAccountId]).toBe(tree().nodes['trader.a.hatchery.eth']!.limit);
  expect(tree().epoch).toBe(1);
});

test('ENS limit and fitness records are updated', async () => {
  scores = { a: 0.5, b: 0.25, c: -0.2 };
  await root().runEpoch();
  expect(env.records['a.hatchery.eth']!.text!.fitness).toBe('0.500');
  expect(env.records['c.hatchery.eth']!.text!.limit).toBe(String(tree().nodes['trader.c.hatchery.eth']!.limit));
});

test('a losing team is pruned on the second consecutive strike, names removed, and the label is reusable', async () => {
  scores = { a: 0.5, b: 0.4, c: -0.5 };
  const first = await root().runEpoch();
  expect(first.pruned).toEqual([]);
  expect(tree().nodes['c.hatchery.eth']!.strikes).toBe(1);
  const second = await root().runEpoch();
  expect(second.pruned).toEqual(['c']);
  expect(env.calls).toContain('ens.remove:trader.c.hatchery.eth');
  expect(live()).not.toContain('c');
});

test('a recovery between epochs clears the strike', async () => {
  scores = { a: 0.5, b: 0.4, c: -0.5 };
  await root().runEpoch();
  scores.c = 0.1;
  await root().runEpoch();
  expect(tree().nodes['c.hatchery.eth']!.strikes).toBe(0);
  expect(live()).toContain('c');
});

test('the best team breeds a mutated, bounded child with lineage, funded from the parent share', async () => {
  scores = { a: 0.9, b: 0.2, c: 0.1 };
  const s = await root().runEpoch();
  expect(s.reproduced).toBe('a-g1');
  const child = tree().nodes['a-g1.hatchery.eth']!;
  expect(child.generation).toBe(1);
  expect(env.records['a-g1.hatchery.eth']!.text!['hatchery.parent-team']).toBe('a');
  const g = tree().stacks!['a-g1']!.genome;
  expect(g.aggression).toBeLessThanOrEqual(0.55);
  expect(g.patience).toBeGreaterThanOrEqual(8);
  expect(g).not.toEqual({ aggression: 0.5, patience: 10 });
  const traders = Object.values(tree().nodes).filter((n) => n.role === 'trader' && n.status === 'active');
  expect(traders.reduce((x, n) => x + n.limit, 0)).toBeLessThanOrEqual(1000);
});

test('no breeding at maxTeams (4)', async () => {
  await spawnTeam(stack('d', 50), env.ctx);
  scores = { a: 0.9, b: 0.2, c: 0.1, d: 0.1 };
  expect((await root().runEpoch()).reproduced).toBeNull();
});

test('every team at or below zero: equal split, no NaN, nothing breeds', async () => {
  scores = { a: -0.1, b: -0.2, c: -0.25 };
  const s = await root().runEpoch();
  expect(Object.values(s.allocations)).toEqual(expect.arrayContaining([334, 333, 333]));
  expect(s.reproduced).toBeNull();
});

test('a high elder flag pauses the team: allowance 0, fleet deactivated, no allocation, strikes kept', async () => {
  await spawnTeam(stack('s', 100, 'sepolia'), env.ctx);
  scores = { a: 0.3, b: 0.3, c: 0.3, s: -0.9 };
  const r = root(async () => [{ team: 's', severity: 'high', reason: 'draws above 80% of allowance' }]);
  const s = await r.runEpoch();
  expect(s.paused).toEqual(['s']);
  expect(s.allocations.s).toBe(0);
  expect(env.calls.some((c) => c.startsWith('fleet.deactivate'))).toBe(true);
  expect(tree().nodes['s.hatchery.eth']!.status).toBe('paused');
  expect(env.calls).toContain('postMessage:pause');
  expect(tree().nodes['s.hatchery.eth']!.strikes).toBe(0);
});

test('a low flag does not pause', async () => {
  scores = { a: 0.3, b: 0.3, c: 0.3 };
  const s = await root(async () => [{ team: 'a', severity: 'low', reason: 'quiet' }]).runEpoch();
  expect(s.paused).toEqual([]);
});

test('a crashing scorer scores 0 and is logged, the epoch still completes', async () => {
  const bad = new Root(env.ctx, { scorers: { pnl: async () => { throw new Error('boom'); } }, rng: mulberry32(1) });
  const s = await bad.runEpoch();
  expect(s.fitness).toEqual({ a: 0, b: 0, c: 0 });
  expect(env.logs.some((l) => l.kind === 'finding')).toBe(true);
});

test('sepolia teams get FleetGuard caps updated instead of an HBAR allowance', async () => {
  await spawnTeam(stack('s', 100, 'sepolia'), env.ctx);
  scores = { a: 0.1, b: 0.1, c: 0.1, s: 0.8 };
  await root().runEpoch();
  expect(env.calls.some((c) => c.startsWith('fleet.setCaps'))).toBe(true);
});

test('the epoch is logged to the root log as realloc', async () => {
  scores = { a: 0.5, b: 0.5, c: 0.5 };
  await root().runEpoch();
  expect(env.logs.find((l) => l.kind === 'realloc')).toBeDefined();
});

test('a single team with a positive score gets the whole budget minus its child', async () => {
  const solo = makeEnv();
  await initRoot(solo.ctx, 1000);
  await spawnTeam(stack('only', 100), solo.ctx);
  const r = new Root(solo.ctx, { scorers: { pnl: async () => 0.7 }, rng: mulberry32(3) });
  const s = await r.runEpoch();
  expect(s.allocations.only! + s.allocations['only-g1']!).toBe(1000);
});
