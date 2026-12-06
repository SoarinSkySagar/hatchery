import { readFileSync } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import { Warden } from '../src/agents/warden';
import { runEpochV2 } from '../src/agents/epochV2';
import type { VenuePort } from '../src/evm/venues';
import type { Forecast } from '../src/messages/schema';
import { loadDesk } from '../src/stack/desk';
import { initRoot } from '../src/tree/spawn';
import { spawnDesk } from '../src/tree/spawnV2';
import { makeEnv } from './fakes';
import { EnsQueue } from '../src/tree/ensQueue';
import { createTaskNode } from '../src/tree/taskNodes';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const D = 'hbar-desk.hatchery.eth';
const N = (i: string) => `${i}.${D}`;
let env: ReturnType<typeof makeEnv>;
let calls: string[];
let value: Record<string, number>;
let hold: Record<string, number>;
let pos: Record<string, boolean>;
let price: number;
let allowed: Record<string, number>;
let cash: Record<string, number>;

const venue = (): VenuePort =>
  ({
    kind: 'hedera', asset: 'HBAR',
    price: async () => ({ price, stale: false }),
    value: async (a: string) => ({ usd: value[a] ?? 100, parts: { hbar: hold[a] ?? 0, allowance: allowed[a] ?? 0, usd: cash[a] ?? 0 } }),
    position: async (a: string) => (pos[a] ? { isLong: true, margin: 5, size: 10 } : null),
    perpClose: async () => { calls.push('close'); },
    spot: async (_t: unknown, side: string, usd: number) => { calls.push(`spot:${side}:${usd}`); return 'tx'; },
    // like the real venue: the allowance counts as capital, so raising it raises the trader's value by the difference
    allow: async (a: string, usd: number) => { calls.push(`allow:${a}:${usd}`); value[a] = (value[a] ?? 100) + usd - (allowed[a] ?? 0); allowed[a] = usd; return 'tx'; },
    refund: async (_t: unknown, usd: number) => { calls.push(`refund:${usd}`); return 'tx'; },
    deactivate: async (a: string) => { calls.push(`deactivate:${a}`); },
    registerAgent: async (a: string) => { calls.push(`register:${a}`); },
  }) as unknown as VenuePort;

const tree = () => env.ctx.store.load()!;
const addr = (i: string) => tree().nodes[N(i)]!.evmAddress;
const edit = (f: (t: ReturnType<typeof tree>) => void) => { const t = tree(); f(t); env.ctx.store.save(t); };
const forecast = (by: string, direction: 1 | -1, confidence: number, epoch = 0): Forecast => ({ kind: 'forecast', asset: 'HBAR', direction, confidence, horizon: 'epoch', topic: 'x', sourceHashes: [], by, epoch, ts: 1 });
const deps = () => ({ venues: { hedera: venue(), sepolia: venue() }, computePool: 120, floorUsd: 20, writeEns: true });

beforeEach(async () => {
  env = makeEnv();
  calls = []; value = {}; hold = {}; pos = {}; price = 0.05; allowed = {}; cash = {};
  await initRoot(env.ctx, 1000);
  await spawnDesk(loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8')), env.ctx, venue());
  calls.length = 0; value = {}; allowed = {}; cash = {}; // spawn's allowances are the starting capital (value 100 each)
});

test('stop-loss closes positions first, then sells holdings, zeroes the allowance and deactivates', async () => {
  value[addr('perps')] = 79; pos[addr('perps')] = true; hold[addr('perps')] = 12;
  const w = new Warden(env.ctx, { hedera: venue(), sepolia: venue() });
  const r = await w.check({ [N('perps')]: 79 });
  expect(r.stopped).toEqual([N('perps')]);
  const mine = calls.filter((c) => !c.startsWith('register'));
  expect(mine).toEqual(['close', 'spot:sell:12', `allow:${addr('perps')}:0`, `deactivate:${addr('perps')}`]);
  expect(tree().nodes[N('perps')]!.status).toBe('stopped');
});

test('a stop lowers the tree risk factor by 0.8 and clean epochs restore 5 % each', async () => {
  const w = new Warden(env.ctx, { hedera: venue(), sepolia: venue() });
  await w.check({ [N('spot')]: 70 });
  expect(tree().risk!.rho).toBeCloseTo(0.8, 6);
  await runEpochV2(env.ctx, deps());
  expect(tree().risk!.rho).toBeCloseTo(0.84, 6);
  await runEpochV2(env.ctx, deps());
  expect(tree().risk!.rho).toBeCloseTo(0.882, 6);
});

test('take-profit raises the baseline only when the trader has one', async () => {
  edit((t) => { t.nodes[N('spot')]!.risk!.t = 0.5; });
  const w = new Warden(env.ctx, { hedera: venue(), sepolia: venue() });
  const r = await w.check({ [N('spot')]: 160, [N('perps')]: 160 });
  expect(r.tookProfit).toEqual([N('spot')]);
  expect(tree().nodes[N('spot')]!.risk!.V0).toBe(160);
  expect(tree().nodes[N('perps')]!.risk!.V0).toBeCloseTo(100, 6);
});

test('money follows reputation down the tree and adds up to the desk capital', async () => {
  edit((t) => { t.nodes[N('spot')]!.rep = 3; });
  const s = await runEpochV2(env.ctx, deps());
  expect(s.money[N('spot')]! > s.money[N('perps')]!).toBe(true);
  expect(Object.values(s.money).reduce((a, b) => a + b, 0)).toBe(300);
  expect(calls.some((c) => c.startsWith(`allow:${addr('spot')}`))).toBe(true);
});

test('money moved by reallocation is reported as a flow and is not counted as the next epoch\'s return', async () => {
  edit((t) => { t.nodes[N('spot')]!.rep = 3; });
  const s = await runEpochV2(env.ctx, deps());
  // spot gets more than it held; the difference is a flow, and its baseline for the next return moves with it
  expect(s.flows[N('spot')]!).toBeGreaterThan(0);
  const after = env.ctx.store.load()!.nodes[N('spot')]!;
  expect(after.lastValue).toBeCloseTo(s.values[N('spot')]! + s.flows[N('spot')]!, 2);
});

test('a share cut through a smaller allowance lowers the stop-loss baseline with it (no false stop next epoch)', async () => {
  // live bug: all capital sat in undrawn allowance, the epoch cut it, V0 stayed high and the floor tripped a stop-loss
  for (const i of ['spot', 'perps', 'buyer']) allowed[addr(i)] = 100;
  edit((t) => { t.nodes[N('spot')]!.rep = 5; t.nodes[N('perps')]!.rep = 0.2; });
  const s = await runEpochV2(env.ctx, deps());
  const cut = s.money[N('perps')]!;
  expect(cut).toBeLessThan(80); // below the old floor (80 % of 100)
  expect(s.flows[N('perps')]!).toBeCloseTo(cut - 100, 2);
  expect(tree().nodes[N('perps')]!.risk!.V0).toBeCloseTo(cut, 2);
  value[addr('perps')] = cut; // what it now holds
  const w = new Warden(env.ctx, { hedera: venue(), sepolia: venue() });
  expect((await w.check({ [N('perps')]: cut })).stopped).toEqual([]);
});

test('a trader that gained earns reputation, one that lost loses it', async () => {
  value[addr('spot')] = 110; value[addr('perps')] = 90;
  edit((t) => { for (const i of ['spot', 'perps', 'buyer']) t.nodes[N(i)]!.lastValue = 100; });
  const s = await runEpochV2(env.ctx, deps());
  expect(s.reputations[N('spot')]! > 1).toBe(true);
  expect(s.reputations[N('perps')]! < 1).toBe(true);
  expect(s.returns[N('spot')]).toBeCloseTo(0.1, 6);
});

test('compute follows reputation among researchers', async () => {
  edit((t) => { t.nodes[`news.intel.${D}`]!.rep = 3; });
  const s = await runEpochV2(env.ctx, deps());
  const news = s.compute[`news.intel.${D}`]!;
  const social = s.compute[`social.intel.${D}`]!;
  expect(news).toBeGreaterThan(social);
  expect(news + social).toBe(120);
});

test('a forecast that called the move raises reputation, a wrong one lowers it', async () => {
  edit((t) => { t.lastPrices = { HBAR: 0.05 }; });
  price = 0.06; // up
  const intel = tree().nodes[`intel.${D}`]!;
  env.topics.set(intel.topics.reports!, [forecast(`news.intel.${D}`, 1, 0.9), forecast(`social.intel.${D}`, -1, 0.9)]);
  const s = await runEpochV2(env.ctx, deps());
  expect(s.reputations[`news.intel.${D}`]!).toBeGreaterThan(1);
  expect(s.reputations[`social.intel.${D}`]!).toBeLessThan(1);
});

const noProbation = () => ({ ...deps(), evolve: { probationSec: 0, probationEpochs: 0 } });

test('a researcher below the floor for two epochs after probation is reborn with a new focus', async () => {
  const S = `social.intel.${D}`;
  edit((t) => { t.nodes[S]!.rep = 0.05; });
  await runEpochV2(env.ctx, noProbation());
  expect(tree().nodes[S]!.generation).toBe(0);
  const s = await runEpochV2(env.ctx, noProbation());
  expect(tree().nodes[S]).toMatchObject({ status: 'active', generation: 1, rep: 1, lowRepEpochs: 0, focus: 'hashgraph council' });
  expect(s.closed).toContain(S);
  expect(s.cut).toContainEqual({ name: S, reason: 'low-rep' });
  expect(s.reborn).toContain(S);
  expect(env.logs.find((l) => l.kind === 'cut' && l.agent === S)!.data).toMatchObject({ reason: 'low-rep' });
  expect(env.logs.find((l) => l.kind === 'reborn' && l.agent === S)!.data).toMatchObject({ generation: 1, focus: 'hashgraph council' });
});

test('a researcher inside probation is not cut', async () => {
  const S = `social.intel.${D}`;
  edit((t) => { t.nodes[S]!.rep = 0.05; });
  await runEpochV2(env.ctx, deps());
  const s = await runEpochV2(env.ctx, deps());
  expect(tree().nodes[S]).toMatchObject({ status: 'active', generation: 0 });
  expect(s.cut).toEqual([]);
});

test('a desk whose researchers were pruned before gets them back', async () => {
  const S = `social.intel.${D}`;
  edit((t) => { t.nodes[S]!.status = 'pruned'; t.nodes[S]!.rep = 0.1; });
  const s = await runEpochV2(env.ctx, deps());
  expect(tree().nodes[S]).toMatchObject({ status: 'active', generation: 1, rep: 1 });
  expect(s.reborn).toContain(S);
  expect(s.compute[S]).toBeGreaterThan(0);
});

test('the epoch advances the counter and remembers prices and values', async () => {
  const s = await runEpochV2(env.ctx, deps());
  expect(s.epoch).toBe(1);
  expect(tree().epoch).toBe(1);
  expect(tree().lastPrices!.HBAR).toBe(0.05);
  expect(tree().nodes[N('spot')]!.lastValue).toBe(100);
});

test('allocation is whole numbers even with equal reputations and an odd pool', async () => {
  value[addr('spot')] = 101; // the pool is what the traders hold: 101 + 100 + 100
  const s = await runEpochV2(env.ctx, deps());
  for (const v of Object.values(s.money)) expect(Number.isInteger(v)).toBe(true);
  expect(Object.values(s.money).reduce((a, b) => a + b, 0)).toBe(301);
});

test('losses persist: the capital pool is what the traders actually hold, so an epoch never refills a loss', async () => {
  value[addr('spot')] = 70; // lost 30 (above the stop? floor is 80, so stopped); use a smaller loss instead
  value[addr('spot')] = 85; value[addr('perps')] = 100; value[addr('buyer')] = 100;
  const s = await runEpochV2(env.ctx, deps());
  expect(Object.values(s.money).reduce((a, b) => a + b, 0)).toBe(285);
});

test('a stopped trader is reborn the same epoch with rep 0.5 and re-registered', async () => {
  value[addr('spot')] = 75; // below the floor: stopped
  const s = await runEpochV2(env.ctx, deps());
  expect(s.stopped).toEqual([N('spot')]);
  const i = calls.indexOf(`deactivate:${addr('spot')}`);
  expect(i).toBeGreaterThanOrEqual(0);
  expect(calls.slice(i).some((c) => c === `register:${addr('spot')}`)).toBe(true);
  expect(tree().nodes[N('spot')]).toMatchObject({ status: 'active', generation: 1, rep: 0.5, score: 1 });
  expect(s.money[N('spot')]).toBeGreaterThan(0);
  expect(s.cut).toContainEqual({ name: N('spot'), reason: 'stopped' });
  expect(Object.values(s.money).reduce((a, b) => a + b, 0)).toBe(275); // its 75 joins the pool, the loss stays lost
});

test('a trader that holds more than its new share returns the surplus cash to the root, never more than its cash', async () => {
  edit((t) => { t.nodes[N('perps')]!.rep = 0.2; t.nodes[N('spot')]!.rep = 5; });
  cash[addr('perps')] = 500; // plenty of cash to give back
  const s = await runEpochV2(env.ctx, deps());
  const over = 100 - s.money[N('perps')]!;
  expect(over).toBeGreaterThan(0);
  expect(calls).toContain(`refund:${over}`);
  calls.length = 0;
  cash[addr('perps')] = 3;
  await runEpochV2(env.ctx, deps());
  expect(calls.filter((c) => c.startsWith('refund')).every((c) => Number(c.split(':')[1]) <= 3)).toBe(true);
});

test('the epoch queues removal of the names of this epoch task nodes', async () => {
  const q = new EnsQueue(`${mkdtempSync(`${tmpdir()}/hatchery-eq-`)}/q.json`);
  const t = tree();
  const task = createTaskNode(t, t.nodes[`news.intel.${D}`]!, 'etf-flows', 'researcher', { topic: 'etf flows' });
  env.ctx.store.save(t);
  q.enqueue({ op: 'create', name: task.name, parent: task.parent!, label: task.label, records: {} });
  await q.drain(env.ctx.ens, '0x0000000000000000000000000000000000000abc', 5); // it has a name by now
  await runEpochV2(env.ctx, { ...deps(), ensQueue: q });
  expect(q.size()).toBe(1);
  expect((q as unknown as { jobs: { op: string; name: string }[] }).jobs[0]).toMatchObject({ op: 'remove', name: task.name });
});

test('outside peers are graded like researchers: a call that matched the real move raises their reputation, a wrong one lowers it', async () => {
  const { ensurePermanent } = await import('../src/tree/spawnV2');
  await ensurePermanent(env.ctx);
  edit((t) => {
    t.lastPrices = { HBAR: 0.05 };
    t.peers = { right: { signalUrl: 'https://a', payTo: '0.0.1', maxHbar: 1, rep: 1 }, wrong: { signalUrl: 'https://b', payTo: '0.0.2', maxHbar: 1, rep: 1 }, quiet: { signalUrl: 'https://c', payTo: '0.0.3', maxHbar: 1, rep: 1 } };
  });
  price = 0.06; // up
  const out = (peer: string, direction: 1 | -1, epoch = 0) => ({ kind: 'outside-forecast', peer, forecast: { ...forecast(`peer:${peer}`, direction, 0.9, epoch) } });
  env.topics.set(tree().nodes['embassy.hatchery.eth']!.topics.reports!, [out('right', 1), out('wrong', -1), out('quiet', 1, 5)]); // quiet's is for another epoch
  await runEpochV2(env.ctx, deps());
  expect(tree().peers!.right!.rep).toBeGreaterThan(1);
  expect(tree().peers!.wrong!.rep).toBeLessThan(1);
  expect(tree().peers!.quiet!.rep).toBe(1);
});

test('registry caps get headroom and are not rewritten while the share stays inside them', async () => {
  const caps: Record<string, number> = {};
  const v = (): VenuePort => ({ ...venue(), registerAgent: async (a: string, c: { maxPerSwapUsd: number }) => { calls.push(`register:${a}`); caps[a] = c.maxPerSwapUsd; } }) as unknown as VenuePort;
  const d = () => ({ ...deps(), venues: { hedera: v(), sepolia: v() } });
  await runEpochV2(env.ctx, d());
  const spot = tree().nodes[N('spot')]!;
  expect(caps[spot.evmAddress]).toBeCloseTo(spot.limit! * 1.25, 1);
  expect(spot.capUsd).toBe(caps[spot.evmAddress]);
  calls.length = 0;
  await runEpochV2(env.ctx, d());
  expect(calls.filter((c) => c.startsWith('register'))).toEqual([]);
  // a share that outgrows its cap gets a new one
  edit((t) => { t.nodes[N('spot')]!.capUsd = 1; });
  await runEpochV2(env.ctx, d());
  expect(calls.filter((c) => c.startsWith('register'))).toEqual([`register:${addr('spot')}`]);
});

test('hedera and sepolia trader steps run side by side, each chain in order', async () => {
  edit((t) => { t.nodes[N('spot')]!.venue = 'sepolia'; });
  const log: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  // the first epoch writes every trader's caps (no cap recorded yet), so registerAgent marks each step
  const slow = (): VenuePort => ({ ...venue(), registerAgent: async () => { log.push('sepolia:start'); await gate; log.push('sepolia:end'); } }) as unknown as VenuePort;
  const fast = (): VenuePort => ({ ...venue(), registerAgent: async (a: string) => { log.push(`hedera:${a}`); if (log.filter((x) => x.startsWith('hedera')).length === 2) release(); } }) as unknown as VenuePort;
  await runEpochV2(env.ctx, { ...deps(), venues: { hedera: fast(), sepolia: slow() } });
  // the hedera steps finished while the sepolia step was still waiting on its chain
  expect(log.indexOf('sepolia:start')).toBeLessThan(log.indexOf('sepolia:end'));
  expect(log.filter((x) => x.startsWith('hedera'))).toHaveLength(2);
  expect(log.indexOf('sepolia:end')).toBeGreaterThan(log.findIndex((x) => x.startsWith('hedera')));
});

const task = (host: string, label: string) => { const t = tree(); const n = createTaskNode(t, t.nodes[host]!, label, 'researcher', { topic: label }); env.ctx.store.save(t); return n.name; };
const report = (...fs: Forecast[]) => { const intel = tree().nodes[`intel.${D}`]!; env.topics.set(intel.topics.reports!, [...(env.topics.get(intel.topics.reports!) ?? []), ...fs]); };

test('a task node that reported this epoch with rep >= 1 survives and keeps a compute share; others are retired', async () => {
  edit((t) => { t.lastPrices = { HBAR: 0.05 }; });
  price = 0.06; // up
  const good = task(`news.intel.${D}`, 'good'), bad = task(`news.intel.${D}`, 'bad'), quiet = task(`news.intel.${D}`, 'quiet');
  report(forecast(good, 1, 0.8), forecast(bad, -1, 0.8));
  const s = await runEpochV2(env.ctx, deps());
  expect(tree().nodes[good]!.status).toBe('active');
  expect(tree().nodes[bad]!.status).toBe('pruned');
  expect(tree().nodes[quiet]!.status).toBe('pruned');
  expect(s.survived).toEqual([good]);
  expect(s.compute[good]).toBeGreaterThan(0);
  expect(env.logs.find((l) => l.kind === 'survived')).toMatchObject({ agent: good });
});

test('children of a retired task node are retired with it', async () => {
  edit((t) => { t.lastPrices = { HBAR: 0.05 }; });
  price = 0.06;
  const quiet = task(`news.intel.${D}`, 'quiet');
  const kid = task(quiet, 'kid');
  report(forecast(kid, 1, 0.8));
  await runEpochV2(env.ctx, deps());
  expect(tree().nodes[kid]!.status).toBe('pruned');
});

test('a forecast from an earlier epoch is not scored again', async () => {
  edit((t) => { t.lastPrices = { HBAR: 0.05 }; t.epoch = 1; });
  price = 0.06;
  report(forecast(`news.intel.${D}`, 1, 0.9, 0));
  const s = await runEpochV2(env.ctx, deps());
  expect(s.reputations[`news.intel.${D}`]).toBe(1);
});

test('the summary reports the deepest active depth', async () => {
  edit((t) => { t.lastPrices = { HBAR: 0.05 }; });
  price = 0.06;
  const a = task(`news.intel.${D}`, 'a');
  const b = task(a, 'b');
  report(forecast(a, 1, 0.8), forecast(b, 1, 0.8));
  const s = await runEpochV2(env.ctx, deps());
  expect(s.deepest).toBe(tree().nodes[b]!.depth);
});

const nowS = () => Math.floor(Date.now() / 1000);

test('trader score falls 15x faster than allocation rep', async () => {
  value[addr('spot')] = 95;
  edit((t) => { t.nodes[N('spot')]!.lastValue = 100; });
  await runEpochV2(env.ctx, deps());
  expect(tree().nodes[N('spot')]!.score).toBeCloseTo(Math.exp(-1.5), 3);
  expect(tree().nodes[N('spot')]!.rep).toBeCloseTo(Math.exp(-0.1), 3);
});

test('a trader with score below 0.2 for two epochs is reborn: position closed, holdings sold, new genome, generation +1', async () => {
  pos[addr('perps')] = true; hold[addr('perps')] = 12;
  edit((t) => { t.nodes[N('perps')]!.score = 0.1; });
  await runEpochV2(env.ctx, noProbation());
  expect(tree().nodes[N('perps')]!.generation).toBe(0);
  calls.length = 0;
  const s = await runEpochV2(env.ctx, noProbation());
  const n = tree().nodes[N('perps')]!;
  expect(n).toMatchObject({ status: 'active', generation: 1, rep: 1, score: 1, lowRepEpochs: 0 });
  expect(Object.keys(n.genome).sort()).toEqual(['cool', 'minConf', 'size']);
  expect(calls.indexOf('close')).toBeLessThan(calls.indexOf('spot:sell:11.35')); // 12 less the $0.65 fee float
  expect(calls.indexOf('close')).toBeGreaterThanOrEqual(0);
  expect(calls).not.toContain(`deactivate:${addr('perps')}`);
  expect(s.cut).toContainEqual({ name: N('perps'), reason: 'low-score' });
  expect(env.logs.find((l) => l.kind === 'reborn' && l.agent === N('perps'))!.data).toMatchObject({ generation: 1, parent: N('perps') });
});

test('an idle trader past probation is reborn; one holding the asset is not', async () => {
  hold[addr('buyer')] = 5;
  edit((t) => {
    t.nodes[N('spot')]!.lastActiveAt = nowS() - 100;
    t.nodes[N('buyer')]!.lastActiveAt = nowS() - 100;
    t.nodes[N('perps')]!.lastActiveAt = nowS();
  });
  const s = await runEpochV2(env.ctx, { ...deps(), evolve: { probationSec: 0, probationEpochs: 0, idleSec: 60 } });
  expect(s.cut).toEqual([{ name: N('spot'), reason: 'idle' }]);
  expect(tree().nodes[N('spot')]!.generation).toBe(1);
  expect(tree().nodes[N('spot')]!.lastActiveAt).toBeGreaterThanOrEqual(nowS() - 5);
});

test('a trader inside probation is never cut for score or idleness', async () => {
  edit((t) => { t.nodes[N('spot')]!.score = 0.1; t.nodes[N('spot')]!.lastActiveAt = 0; });
  await runEpochV2(env.ctx, deps());
  const s = await runEpochV2(env.ctx, deps());
  expect(s.cut).toEqual([]);
  expect(tree().nodes[N('spot')]!.generation).toBe(0);
});

test('a rebirth that fails on chain is logged and the trader is left unchanged', async () => {
  hold[addr('perps')] = 12;
  edit((t) => { t.nodes[N('perps')]!.score = 0.1; t.nodes[N('perps')]!.lowRepEpochs = 1; });
  const bad = { ...venue(), spot: async () => { throw new Error('reverted'); } } as unknown as VenuePort;
  const s = await runEpochV2(env.ctx, { ...noProbation(), venues: { hedera: bad, sepolia: bad } });
  expect(s.epoch).toBe(1);
  expect(tree().nodes[N('perps')]!.generation).toBe(0);
  expect(env.logs.find((l) => l.kind === 'finding' && (l.data as { check: string }).check === 'rebirth-failed')).toBeTruthy();
  expect(s.reborn).not.toContain(N('perps'));
});

test('slow-write epochs put each trader generation in ENS', async () => {
  await runEpochV2(env.ctx, deps());
  expect(env.records[N('spot')]!.text!['hatchery.generation']).toBe('0');
});

test('fee HBAR on a Hedera trader does not keep it from being idle, and a losing perp position does', async () => {
  hold[addr('spot')] = 0.5; // under the fee float (13 HBAR at $0.05 = $0.65)
  pos[addr('perps')] = true; // open, equity 0
  edit((t) => { for (const i of ['spot', 'perps', 'buyer']) t.nodes[N(i)]!.lastActiveAt = nowS() - 100; });
  hold[addr('buyer')] = 5;
  const s = await runEpochV2(env.ctx, { ...deps(), evolve: { probationSec: 0, probationEpochs: 0, idleSec: 60 } });
  expect(s.cut).toEqual([{ name: N('spot'), reason: 'idle' }]);
  expect(calls.filter((c) => c.startsWith('spot:sell'))).toEqual([]); // the fee float is not sold
});

test('with advanceEpoch off (a v1 epoch already advanced the counter) forecasts of the closing epoch are still scored', async () => {
  edit((t) => { t.lastPrices = { HBAR: 0.05 }; t.epoch = 1; });
  price = 0.06;
  report(forecast(`news.intel.${D}`, 1, 0.9, 0));
  const s = await runEpochV2(env.ctx, { ...deps(), advanceEpoch: false });
  expect(s.reputations[`news.intel.${D}`]).toBeGreaterThan(1);
});

test('a trade made while the epoch runs keeps its lastActiveAt', async () => {
  const later = nowS() + 1000;
  const v = venue();
  const realAllow = v.allow;
  v.allow = async (a: string, usd: number) => { edit((t) => { t.nodes[N('spot')]!.lastActiveAt = later; t.nodes[N('spot')]!.lastActionAt = later; }); return realAllow(a as never, usd); };
  edit((t) => { t.nodes[N('spot')]!.rep = 3; }); // its share grows, so the epoch writes its allowance
  await runEpochV2(env.ctx, { ...deps(), venues: { hedera: v, sepolia: v } });
  expect(tree().nodes[N('spot')]!.lastActiveAt).toBe(later);
  expect(tree().nodes[N('spot')]!.lastActionAt).toBe(later);
});

test('the smart-money researcher gets no model compute: it makes no model calls', async () => {
  const { addResearcher } = await import('../src/tree/spawnV2');
  await addResearcher(env.ctx, 'hbar-desk', 'smart');
  const s = await runEpochV2(env.ctx, deps());
  expect(s.compute[`smart.intel.${D}`]).toBeUndefined();
  expect(s.compute[`news.intel.${D}`]! + s.compute[`social.intel.${D}`]!).toBe(120);
});

// ---- deposit model: the root's free tUSD joins the money split ----
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

test('a deposit of 100 free tUSD on the root is split into the traders\' money at the next epoch, as flows', async () => {
  const s = await runEpochV2(env.ctx, { ...deps(), rootFreeUsd: async () => 100 });
  expect(sum(s.money)).toBe(400); // 3 traders x 100 + the deposit
  expect(sum(s.flows)).toBeCloseTo(100, 2); // the deposit is a flow, not P&L
  for (const i of ['spot', 'perps', 'buyer']) {
    expect(calls).toContain(`allow:${addr(i)}:${s.money[N(i)]! - 100}`);
    // next epoch's return starts after the deposit: it is not mistaken for skill
    expect(tree().nodes[N(i)]!.lastValue).toBeCloseTo(s.money[N(i)]!, 2);
    expect(tree().nodes[N(i)]!.risk!.V0).toBeCloseTo(s.money[N(i)]!, 2);
  }
  const next = await runEpochV2(env.ctx, deps());
  for (const i of ['spot', 'perps', 'buyer']) expect(next.returns[N(i)]).toBeCloseTo(0, 6);
});

test('an empty desk is funded from the root\'s free balance alone', async () => {
  for (const i of ['spot', 'perps', 'buyer']) value[addr(i)] = 0;
  edit((t) => { for (const i of ['spot', 'perps', 'buyer']) { t.nodes[N(i)]!.risk!.V0 = 0; t.nodes[N(i)]!.lastValue = 0; } });
  const s = await runEpochV2(env.ctx, { ...deps(), rootFreeUsd: async () => 90 });
  expect(s.stopped).toEqual([]);
  expect(sum(s.money)).toBe(90);
  expect(sum(s.flows)).toBeCloseTo(90, 2);
});

test('without rootFreeUsd the split is unchanged (legacy tree): no new money, no flows', async () => {
  const s = await runEpochV2(env.ctx, deps());
  expect(sum(s.money)).toBe(300);
  expect(sum(s.flows)).toBeCloseTo(0, 2);
});

test('a root balance that cannot be read counts as 0 and is logged, the epoch goes on', async () => {
  const s = await runEpochV2(env.ctx, { ...deps(), rootFreeUsd: async () => { throw new Error('relay down'); } });
  expect(sum(s.money)).toBe(300);
  expect(env.logs.some((l) => l.kind === 'finding' && (l.data as { check?: string }).check === 'root-free-balance')).toBe(true);
});

// ---- desks the owner paused ----
const pauseDesk = () => edit((t) => { for (const n of Object.values(t.nodes)) if ((n.name === D || n.name.endsWith(`.${D}`)) && n.status === 'active') n.status = 'paused'; });

test('a paused desk is left out of the money split, the evolution cuts and its traders\' allowances', async () => {
  pauseDesk();
  edit((t) => { t.nodes[N('spot')]!.rep = 3; t.nodes[N('perps')]!.lowRepEpochs = 5; t.nodes[N('perps')]!.bornAt = 0; t.nodes[N('perps')]!.bornEpoch = -10; });
  const s = await runEpochV2(env.ctx, { ...deps(), rootFreeUsd: async () => 100, evolve: { probationSec: 0, probationEpochs: 0, idleSec: 0 } });
  expect(s.money).toEqual({});
  expect(s.flows).toEqual({});
  expect(s.cut).toEqual([]);
  expect(calls.filter((c) => c.startsWith('allow:') || c.startsWith('register:') || c.startsWith('refund:'))).toEqual([]);
  for (const i of ['spot', 'perps', 'buyer']) expect(tree().nodes[N(i)]!.status).toBe('paused');
  expect(tree().nodes[D]!.status).toBe('paused');
});

test('the warden still guards a paused desk: a paused trader under its floor is stopped, positions closed first', async () => {
  pauseDesk();
  value[addr('perps')] = 70; pos[addr('perps')] = true;
  const s = await runEpochV2(env.ctx, deps());
  expect(s.stopped).toEqual([N('perps')]);
  expect(calls).toContain('close');
  expect(calls).toContain(`allow:${addr('perps')}:0`);
  expect(tree().nodes[N('perps')]!.status).toBe('stopped');
});

test('a pause made while the epoch runs is kept (the epoch\'s save does not overwrite it), and so is a resume', async () => {
  // the owner acts after the epoch has read the tree for the last time before its saves
  const during = (f: () => void) => (name: string) => { if (name === '5 close nodes') f(); };
  await runEpochV2(env.ctx, { ...deps(), onPhase: during(pauseDesk) });
  expect(tree().nodes[D]!.status).toBe('paused');
  expect(tree().nodes[N('spot')]!.status).toBe('paused');

  const resume = () => edit((t) => { for (const n of Object.values(t.nodes)) if (n.status === 'paused') n.status = 'active'; });
  await runEpochV2(env.ctx, { ...deps(), onPhase: during(resume) });
  expect(tree().nodes[D]!.status).toBe('active');
  expect(tree().nodes[N('spot')]!.status).toBe('active');
});

// ---- money per network: two desks, two roots; money never crosses chains ----
const ethDesk = () => loadDesk(readFileSync(new URL('../../templates/eth-desk.yaml', import.meta.url), 'utf8'));
const E = (i: string) => `${i}.eth-desk.hatchery.eth`;

test('each network splits its own pool: hedera desks share the Hedera root\'s free tUSD, sepolia desks the Sepolia root\'s', async () => {
  const ethCalls: string[] = [];
  const sep = { ...venue(), kind: 'sepolia', asset: 'ETH', allow: async (a: string, usd: number) => { ethCalls.push(`allow:${a}:${usd}`); allowed[a] = usd; return 'tx'; } } as unknown as VenuePort;
  await spawnDesk(ethDesk(), env.ctx, sep, { capital: 0 });
  for (const i of ['spot', 'buyer']) value[tree().nodes[E(i)]!.evmAddress] = 0;
  edit((t) => { for (const i of ['spot', 'buyer']) { t.nodes[E(i)]!.risk!.V0 = 0; t.nodes[E(i)]!.lastValue = 0; } t.nodes[D]!.rep = 5; });
  const s = await runEpochV2(env.ctx, { ...deps(), venues: { hedera: venue(), sepolia: sep }, rootFreeUsd: { hedera: async () => 100, sepolia: async () => 50 } });
  // hedera: 3 x 100 held + 100 free; sepolia: 0 held + 50 free, whatever the desks' reputations
  const on = (suffix: string) => sum(Object.fromEntries(Object.entries(s.money).filter(([k]) => k.endsWith(suffix))));
  expect(on(`.${D}`)).toBe(400);
  expect(on('.eth-desk.hatchery.eth')).toBe(50);
  expect(ethCalls.length).toBe(2);
});

test('a free balance is read only for a network with an active desk', async () => {
  let sepoliaReads = 0;
  await runEpochV2(env.ctx, { ...deps(), rootFreeUsd: { hedera: async () => 0, sepolia: async () => { sepoliaReads++; return 10; } } });
  expect(sepoliaReads).toBe(0);
});

test('sepolia traders are fuelled through sepoliaFuel (gas from the user\'s Sepolia root), hedera traders through fuel', async () => {
  await spawnDesk(ethDesk(), env.ctx, venue(), { capital: 0 });
  const fuelled: string[] = [];
  await runEpochV2(env.ctx, { ...deps(), fuel: async (id) => { fuelled.push(`hbar:${id}`); }, sepoliaFuel: async (a) => { fuelled.push(`eth:${a}`); } });
  const t = tree();
  expect(fuelled.filter((f) => f.startsWith('eth:')).sort()).toEqual(['spot', 'buyer'].map((i) => `eth:${t.nodes[E(i)]!.evmAddress}`).sort());
  expect(fuelled.filter((f) => f.startsWith('hbar:')).length).toBe(3);
});
