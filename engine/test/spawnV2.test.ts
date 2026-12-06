import { readFileSync } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import { loadDesk } from '../src/stack/desk';
import { DEFAULT_START_CAP_USD, ensurePermanent, spawnDesk, TRADER_GAS_HBAR } from '../src/tree/spawnV2';
import { initRoot } from '../src/tree/spawn';
import type { VenuePort } from '../src/evm/venues';
import { makeEnv } from './fakes';

const tpl = (n: string) => readFileSync(new URL(`../../templates/${n}.yaml`, import.meta.url), 'utf8');
let env: ReturnType<typeof makeEnv>;
let venueCalls: string[];
const venue = (kind: 'hedera' | 'sepolia'): VenuePort =>
  ({
    kind,
    asset: kind === 'hedera' ? 'HBAR' : 'ETH',
    allow: async (a: string, usd: number) => { venueCalls.push(`allow:${a}:${usd}`); return 'tx'; },
    registerAgent: async (a: string, c: { maxLeverage: number }) => { venueCalls.push(`register:${a}:${c.maxLeverage}`); },
    price: async () => ({ price: 1, stale: false }),
  }) as unknown as VenuePort;
const tree = () => env.ctx.store.load()!;
const names = () => Object.keys(tree().nodes);

beforeEach(async () => {
  env = makeEnv();
  venueCalls = [];
  await initRoot(env.ctx, 1000);
});

test('both templates load', () => {
  expect(loadDesk(tpl('eth-desk')).venue).toBe('sepolia');
  expect(loadDesk(tpl('hbar-desk')).instruments).toContain('perps');
});

test('a sepolia desk with perps is rejected before any call', () => {
  const before = env.calls.length;
  const bad = tpl('eth-desk').replace('instruments: [spot, buyer]', 'instruments: [spot, perps]');
  expect(() => loadDesk(bad)).toThrow(/perps/);
  expect(env.calls.length).toBe(before);
});

test('a desk spec is strict: unknown fields and unknown instruments are rejected', () => {
  expect(() => loadDesk(tpl('hbar-desk') + 'code: x\n')).toThrow();
  expect(() => loadDesk(tpl('hbar-desk').replace('[spot, perps, buyer]', '[spot, options]'))).toThrow();
});

test('permanent children are spawned once', async () => {
  await ensurePermanent(env.ctx);
  for (const n of ['warden', 'notary', 'embassy']) expect(names()).toContain(`${n}.hatchery.eth`);
  for (const n of ['gate', 'scout', 'purse']) expect(names()).toContain(`${n}.embassy.hatchery.eth`);
  const before = env.calls.length;
  await ensurePermanent(env.ctx);
  expect(env.calls.length).toBe(before);
  expect(tree().nodes['warden.hatchery.eth']!.durable).toBe(true);
});

test('a desk spawns desk, intel, one researcher per source and one trader per instrument', async () => {
  const d = await spawnDesk(loadDesk(tpl('hbar-desk')), env.ctx, venue('hedera'));
  expect(d.role).toBe('desk');
  const n = tree().nodes;
  expect(n['intel.hbar-desk.hatchery.eth']!.role).toBe('intel');
  expect(n['news.intel.hbar-desk.hatchery.eth']!.role).toBe('researcher');
  expect(n['social.intel.hbar-desk.hatchery.eth']!.role).toBe('researcher');
  for (const i of ['spot', 'perps', 'buyer']) {
    expect(n[`${i}.hbar-desk.hatchery.eth`]!.role).toBe('trader');
    expect(n[`${i}.hbar-desk.hatchery.eth`]!.instrument).toBe(i);
  }
  expect(tree().desks!['hbar-desk']).toBeDefined();
});

test('intel has a peers topic shared by its researchers', async () => {
  await spawnDesk(loadDesk(tpl('hbar-desk')), env.ctx, venue('hedera'));
  const intel = tree().nodes['intel.hbar-desk.hatchery.eth']!;
  expect(intel.topics.peers).toBeDefined();
  expect(env.calls).toContain('createTopic:intel.hbar-desk.hatchery.eth/peers');
});

test('traders hold the capital split equally and carry their CPPI risk; researchers hold nothing', async () => {
  const spec = loadDesk(tpl('hbar-desk'));
  await spawnDesk(spec, env.ctx, venue('hedera'));
  const share = spec.capital / 3;
  for (const i of ['spot', 'perps', 'buyer']) {
    const t = tree().nodes[`${i}.hbar-desk.hatchery.eth`]!;
    expect(t.limit).toBeCloseTo(share, 6);
    expect(t.risk).toMatchObject({ V0: share, s: spec.risk.s, mRisk: spec.risk.mRisk });
    expect(venueCalls).toContain(`allow:${t.evmAddress}:${share}`);
  }
  expect(tree().nodes['news.intel.hbar-desk.hatchery.eth']!.limit).toBe(0);
  expect(venueCalls.filter((c) => c.startsWith('register:')).length).toBe(3);
});

test('only the perps trader gets leverage; spot and buyer are capped at 1x', async () => {
  await spawnDesk(loadDesk(tpl('hbar-desk')), env.ctx, venue('hedera'));
  const lev = (i: string) => venueCalls.find((c) => c.startsWith(`register:${tree().nodes[`${i}.hbar-desk.hatchery.eth`]!.evmAddress}`));
  expect(lev('perps')).toMatch(/:3$/);
  expect(lev('spot')).toMatch(/:1$/);
});

test('ENS names carry kind and reputation, and traders get an ERC-8004 identity', async () => {
  await spawnDesk(loadDesk(tpl('hbar-desk')), env.ctx, venue('hedera'));
  expect(env.records['perps.hbar-desk.hatchery.eth']!.text!['hatchery.kind']).toBe('trader');
  expect(env.records['perps.hbar-desk.hatchery.eth']!.text!['hatchery.rep']).toBe('1');
  expect(tree().nodes['perps.hbar-desk.hatchery.eth']!.erc8004Id).toBeDefined();
});

test('a sepolia desk gives traders a sepolia address, not a Hedera long-zero one', async () => {
  await spawnDesk(loadDesk(tpl('eth-desk')), env.ctx, venue('sepolia'));
  const t = tree().nodes['spot.eth-desk.hatchery.eth']!;
  expect(t.sepoliaAddress).toBe(t.evmAddress);
});

test('the same desk cannot be spawned twice', async () => {
  const spec = loadDesk(tpl('hbar-desk'));
  await spawnDesk(spec, env.ctx, venue('hedera'));
  await expect(spawnDesk(spec, env.ctx, venue('hedera'))).rejects.toThrow(/exists/);
});

// ---- deposit model: a user's desk starts empty and is funded by deposits ----
test('a desk spawned with capital 0 gives no allowances and registers small default caps', async () => {
  const spec = loadDesk(tpl('hbar-desk'));
  await spawnDesk(spec, env.ctx, venue('hedera'), { capital: 0, traderHbar: 2 });
  expect(venueCalls.filter((c) => c.startsWith('allow:'))).toEqual([]);
  expect(venueCalls.filter((c) => c.startsWith('register:')).length).toBe(3);
  for (const i of ['spot', 'perps', 'buyer']) {
    const t = tree().nodes[`${i}.hbar-desk.hatchery.eth`]!;
    expect(t.limit).toBe(0);
    expect(t.risk!.V0).toBe(0);
    expect(t.capUsd).toBe(DEFAULT_START_CAP_USD);
  }
  expect(DEFAULT_START_CAP_USD).toBe(25);
  // the traders start with the given fee HBAR; desk, intel and researchers with none
  expect(env.calls.filter((c) => c === 'createChildAccount:2').length).toBe(3);
  expect(env.calls.filter((c) => c === `createChildAccount:${TRADER_GAS_HBAR}`)).toEqual([]);
});

test('without options a desk keeps the legacy capital and trader HBAR', async () => {
  await spawnDesk(loadDesk(tpl('hbar-desk')), env.ctx, venue('hedera'));
  expect(env.calls.filter((c) => c === `createChildAccount:${TRADER_GAS_HBAR}`).length).toBe(3);
  expect(TRADER_GAS_HBAR).toBe(15);
});

// ---- experiment variants ----
test('a desk can opt into price context and a different confidence threshold; defaults keep today behaviour', () => {
  const base = loadDesk(tpl('hbar-desk'));
  expect(base.intel.priceContext).toBe(false);
  expect(base.trading.minConfidence).toBe(0.55);
  const v = loadDesk(tpl('hbar-desk').replace('debate: true', 'debate: true\n  priceContext: true') + 'trading: { minConfidence: 0.45 }\n');
  expect(v.intel.priceContext).toBe(true);
  expect(v.trading.minConfidence).toBe(0.45);
});

test('the confidence threshold is bounded so a variant cannot trade on noise or never trade', () => {
  for (const bad of ['0.2', '0.95']) expect(() => loadDesk(tpl('hbar-desk') + `trading: { minConfidence: ${bad} }\n`)).toThrow(/minConfidence|Number must/);
});

test('the four experiment templates load and differ from the baselines only in the variant fields', () => {
  for (const [name, price, conf] of [['hbar-price', true, 0.55], ['hbar-bold', false, 0.45], ['eth-price', true, 0.55], ['eth-bold', false, 0.45]] as const) {
    const d = loadDesk(tpl(name));
    expect([d.intel.priceContext, d.trading.minConfidence]).toEqual([price, conf]);
    const baseline = loadDesk(tpl(name.startsWith('hbar') ? 'hbar-desk' : 'eth-desk'));
    expect({ ...d, desk: '', intel: { ...d.intel, priceContext: false, queries: [] }, trading: { minConfidence: 0 } }).toEqual({ ...baseline, desk: '', intel: { ...baseline.intel, priceContext: false, queries: [] }, trading: { minConfidence: 0 } });
  }
});
