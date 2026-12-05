import { readFileSync } from 'node:fs';
import { beforeEach, expect, test, vi } from 'vitest';
import { Runner } from '../src/agents/runner';
import { defaultRegistry } from '../src/blocks/registry';
import type { VenuePort } from '../src/evm/venues';
import type { Llm } from '../src/llm/client';
import { smartTick } from '../src/research/smart';
import type { HoldingRead } from '../src/research/smartMoney';
import { loadDesk } from '../src/stack/desk';
import { initRoot } from '../src/tree/spawn';
import { addResearcher, spawnDesk } from '../src/tree/spawnV2';
import { makeEnv } from './fakes';

const D = 'hbar-desk.hatchery.eth';
const SMART = `smart.intel.${D}`;
const venue = { kind: 'hedera', asset: 'HBAR', allow: async () => 'tx', registerAgent: async () => undefined } as unknown as VenuePort;
const yaml = () => readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8');
let env: ReturnType<typeof makeEnv>;
const tree = () => env.ctx.store.load()!;
const longs = (n: number): HoldingRead[] => Array.from({ length: n }, (_, i) => ({ address: `0x${i}`, weekRoi: 0.5, size: 10 + i, buyUsd: 0, sellUsd: 0 }));
const smart = (hs: HoldingRead[]) => ({ holdings: vi.fn(async () => hs) });

beforeEach(async () => {
  env = makeEnv();
  await initRoot(env.ctx, 1000);
});

test('a desk with the smart source gets a smart-money researcher', async () => {
  await spawnDesk(loadDesk(yaml().replace(/sources: \[.*\]/, 'sources: [news, social, smart]')), env.ctx, venue);
  expect(tree().nodes[SMART]).toMatchObject({ role: 'researcher', topic: 'smart', parent: `intel.${D}`, durable: true });
});

test('the smart-money researcher posts a forecast to intel reports and peers and logs only numbers', async () => {
  await spawnDesk(loadDesk(yaml().replace(/sources: \[.*\]/, 'sources: [news, social, smart]')), env.ctx, venue);
  const before = tree().nodes[SMART]!.compute;
  const f = await smartTick({ ctx: env.ctx, epoch: 7, smart: smart(longs(12)) }, SMART);
  expect(f).toMatchObject({ kind: 'forecast', asset: 'HBAR', direction: 1, topic: 'smart money', by: SMART, epoch: 7 });
  expect(f!.sourceHashes.length).toBeLessThanOrEqual(10);
  const intel = tree().nodes[`intel.${D}`]!;
  expect(env.topics.get(intel.topics.reports!)).toHaveLength(1);
  expect(env.topics.get(intel.topics.peers!)).toHaveLength(1);
  const log = env.logs.find((l) => l.kind === 'report' && l.agent === SMART)!;
  expect(log.data).toMatchObject({ topic: 'smart money', direction: 1, accounts: 12 });
  expect(JSON.stringify(log)).not.toContain('0x1'); // no account addresses in the log, only counts
  expect(tree().nodes[SMART]!.compute).toBe(before); // no model call, no compute spent
});

test('no holders means no forecast and nothing posted; a retired node does nothing', async () => {
  await spawnDesk(loadDesk(yaml().replace(/sources: \[.*\]/, 'sources: [news, social, smart]')), env.ctx, venue);
  expect(await smartTick({ ctx: env.ctx, epoch: 1, smart: smart([]) }, SMART)).toBeNull();
  expect(env.topics.get(tree().nodes[`intel.${D}`]!.topics.reports!) ?? []).toHaveLength(0);
  const t = tree(); t.nodes[SMART]!.status = 'pruned'; env.ctx.store.save(t);
  const s = smart(longs(5));
  expect(await smartTick({ ctx: env.ctx, epoch: 1, smart: s }, SMART)).toBeNull();
  expect(s.holdings).not.toHaveBeenCalled();
});

test('addResearcher gives a live desk a smart-money researcher once, allowed to post on the intel topics', async () => {
  await spawnDesk(loadDesk(yaml().replace(/sources: \[.*\]/, 'sources: [news, social]')), env.ctx, venue);
  expect(tree().nodes[SMART]).toBeUndefined();
  env.calls.length = 0;
  const n = await addResearcher(env.ctx, 'hbar-desk', 'smart');
  expect(n).toMatchObject({ name: SMART, role: 'researcher', topic: 'smart', durable: true, depth: 3 });
  expect(n.topics.log).toBeTruthy();
  expect(env.calls.filter((c) => c.startsWith('updateSubmitKey'))).toHaveLength(2);
  expect(env.ctx.store.keys.get(SMART)).toBeTruthy();
  const accounts = env.calls.filter((c) => c.startsWith('createChildAccount')).length;
  await addResearcher(env.ctx, 'hbar-desk', 'smart');
  expect(env.calls.filter((c) => c.startsWith('createChildAccount')).length).toBe(accounts);
});

test('the runner ticks a smart-money researcher through smartTick', async () => {
  await spawnDesk(loadDesk(yaml().replace(/sources: \[.*\]/, 'sources: [news, social, smart]')), env.ctx, venue);
  const runner = new Runner(env.ctx, { chat: vi.fn(), decide: vi.fn() } as unknown as Llm, defaultRegistry(), { hedera: venue, sepolia: venue });
  runner.smart = smart(longs(6));
  await runner.tick(SMART);
  expect(env.topics.get(tree().nodes[`intel.${D}`]!.topics.reports!)).toHaveLength(1);
});
