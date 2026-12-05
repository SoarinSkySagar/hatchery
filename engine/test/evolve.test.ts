import { readFileSync } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import type { VenuePort } from '../src/evm/venues';
import { mulberry32 } from '../src/policy/mutate';
import { loadDesk } from '../src/stack/desk';
import { initRoot } from '../src/tree/spawn';
import { spawnDesk } from '../src/tree/spawnV2';
import { createTaskNode } from '../src/tree/taskNodes';
import type { Tree } from '../src/tree/types';
import {
  deepestDepth, ensureBirth, nextFocus, EVOLVE_DEFAULTS, flowCompute, GENOME_BOUNDS, isIdle, mutateTrader, pastProbation, seedFor, traderGenome,
} from '../src/tree/evolve';
import { makeEnv } from './fakes';

const D = 'hbar-desk.hatchery.eth';
const N = (i: string) => `${i}.${D}`;
const venue = () => ({ kind: 'hedera', asset: 'HBAR', registerAgent: async () => undefined, allow: async () => 'tx', value: async () => ({ usd: 100, parts: {} }) }) as unknown as VenuePort;
let tree: Tree;

beforeEach(async () => {
  const env = makeEnv();
  await initRoot(env.ctx, 1000);
  await spawnDesk(loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8')), env.ctx, venue());
  tree = env.ctx.store.load()!;
});

test('probation needs both the time and the epochs', () => {
  const n = { ...tree.nodes[N('spot')]!, bornAt: 1000, bornEpoch: 10 };
  const o = EVOLVE_DEFAULTS;
  expect(pastProbation(n, 15, 1000 + 3599, o)).toBe(false);
  expect(pastProbation(n, 12, 1000 + 3600, o)).toBe(false);
  expect(pastProbation(n, 13, 1000 + 3600, o)).toBe(true);
});

test('ensureBirth fills only missing fields', () => {
  tree.nodes[N('spot')]!.bornAt = 5;
  ensureBirth(tree, 7, 9999);
  expect(tree.nodes[N('spot')]!.bornAt).toBe(5);
  expect(tree.nodes[N('perps')]).toMatchObject({ bornAt: 9999, bornEpoch: 7, lastActiveAt: 9999, score: 1 });
  expect(tree.nodes[`news.intel.${D}`]).toMatchObject({ bornAt: 9999, bornEpoch: 7 });
  expect(tree.nodes[`news.intel.${D}`]!.score).toBeUndefined();
});

test('a trader genome starts from the desk threshold and neutral multipliers', () => {
  expect(traderGenome(tree.nodes[N('spot')]!, 0.55)).toEqual({ minConf: 0.55, size: 1, cool: 1 });
  tree.nodes[N('spot')]!.genome = { size: 1.3 };
  expect(traderGenome(tree.nodes[N('spot')]!, 0.55)).toEqual({ minConf: 0.55, size: 1.3, cool: 1 });
});

test('mutation stays inside the bounds and copies from the best same-instrument trader with rep > 1', () => {
  const other = { ...tree.nodes[N('spot')]!, name: 'spot.other.hatchery.eth', rep: 1.5, genome: { minConf: 0.8, size: 1.5, cool: 2 } };
  tree.nodes[other.name] = other;
  const r = mutateTrader(tree, tree.nodes[N('spot')]!, 0.55, mulberry32(1));
  expect(r.parent).toBe(other.name);
  for (const [k, [lo, hi]] of Object.entries(GENOME_BOUNDS)) {
    expect(r.genome[k]).toBeGreaterThanOrEqual(lo);
    expect(r.genome[k]).toBeLessThanOrEqual(hi);
  }
  expect(r.genome.size).toBeGreaterThan(1.1); // near the parent's 1.5, not the cut trader's 1
  other.rep = 1;
  expect(mutateTrader(tree, tree.nodes[N('spot')]!, 0.55, mulberry32(1)).parent).toBe(N('spot'));
});

test('same name and epoch give the same genome', () => {
  const a = mutateTrader(tree, tree.nodes[N('spot')]!, 0.55, mulberry32(seedFor(N('spot'), 4)));
  const b = mutateTrader(tree, tree.nodes[N('spot')]!, 0.55, mulberry32(seedFor(N('spot'), 4)));
  const c = mutateTrader(tree, tree.nodes[N('spot')]!, 0.55, mulberry32(seedFor(N('spot'), 5)));
  expect(a).toEqual(b);
  expect(a.genome).not.toEqual(c.genome);
});

test('a trader holding a position or an asset is never idle', () => {
  const n = { ...tree.nodes[N('perps')]!, lastActiveAt: 0, bornAt: 0 };
  const day = 86_400;
  expect(isIdle(n, { perpHBAR: 3 }, day, 7200)).toBe(false);
  expect(isIdle(n, { hbar: 5 }, day, 7200)).toBe(false);
  expect(isIdle(n, { eth: 2 }, day, 7200)).toBe(false);
  expect(isIdle({ ...n, orders: [{ side: 'buy', trigger: 1, usd: 1, expires: 9 }] }, {}, day, 7200)).toBe(false);
  expect(isIdle(n, { hbar: 0.6, usd: 50 }, 7200, 7200)).toBe(true); // fee HBAR under $1 is not a position
  expect(isIdle(n, {}, 7199, 7200)).toBe(false);
});

test('compute flows down surviving branches by reputation and adds up', () => {
  const host = tree.nodes[`news.intel.${D}`]!;
  const a = createTaskNode(tree, host, 'a', 'researcher', { rep: 2 });
  createTaskNode(tree, host, 'b', 'researcher', { rep: 1 });
  const deep = createTaskNode(tree, a, 'c', 'researcher', { rep: 1 });
  const dead = createTaskNode(tree, host, 'd', 'researcher', { rep: 5 });
  dead.status = 'pruned';
  const out: Record<string, number> = {};
  flowCompute(tree, host.name, 30, out);
  expect(Object.values(out).reduce((x, y) => x + y, 0)).toBe(30);
  expect(out[deep.name]).toBeGreaterThan(0);
  expect(out[dead.name]).toBeUndefined();
  expect(tree.nodes[deep.name]!.compute).toBe(out[deep.name]);
  expect(out[a.name]! + out[deep.name]!).toBeGreaterThan(out[`b.${host.name}`]!);
});

test('deepest depth counts only active nodes', () => {
  const host = tree.nodes[`news.intel.${D}`]!;
  const a = createTaskNode(tree, host, 'a', 'researcher', {});
  const b = createTaskNode(tree, a, 'b', 'researcher', {});
  expect(deepestDepth(tree)).toBe(b.depth);
  b.status = 'pruned';
  expect(deepestDepth(tree)).toBe(a.depth);
});

test('nextFocus picks the best branch topic of the desk, else the next query', () => {
  const host = tree.nodes[`news.intel.${D}`]!;
  const a = createTaskNode(tree, host, 'a', 'researcher', { rep: 1.4, topic: 'etf flows' });
  const b = createTaskNode(tree, host, 'b', 'researcher', { rep: 1.8, topic: 'whale moves' });
  const c = createTaskNode(tree, host, 'c', 'researcher', { rep: 0.7, topic: 'noise' });
  const q = ['hedera hbar', 'hashgraph council', 'hbar etf'];
  expect(nextFocus(tree, 'hbar-desk', new Set([a.name, b.name]), undefined, q)).toBe('whale moves');
  expect(nextFocus(tree, 'hbar-desk', new Set([c.name]), undefined, q)).toBe('hashgraph council'); // nothing beat a coin flip
  expect(nextFocus(tree, 'hbar-desk', new Set(), 'hashgraph council', q)).toBe('hbar etf');
  expect(nextFocus(tree, 'hbar-desk', new Set(), 'hbar etf', q)).toBe('hedera hbar');
  expect(nextFocus(tree, 'other-desk', new Set([b.name]), undefined, q)).toBe('hashgraph council');
});

test('fee HBAR does not count as holding the asset, and an open position counts even at zero equity', () => {
  const n = { ...tree.nodes[N('perps')]!, lastActiveAt: 0, bornAt: 0 };
  expect(isIdle(n, { hbar: 2.5 }, 86_400, 7200, 2)).toBe(true); // $2 is the fee float: only $0.5 above it
  expect(isIdle(n, { hbar: 4 }, 86_400, 7200, 2)).toBe(false);
  expect(isIdle(n, { perpHBAR: 0 }, 86_400, 7200, 0, true)).toBe(false); // a losing position reads equity 0
});
