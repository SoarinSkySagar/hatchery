import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFileSync as read } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import { runEpochV2 } from '../src/agents/epochV2';
import { ensureRaterKey, feedbackArgs, type FeedbackPort } from '../src/identity/reputation';
import type { VenuePort } from '../src/evm/venues';
import { loadDesk } from '../src/stack/desk';
import { initRoot } from '../src/tree/spawn';
import { spawnDesk } from '../src/tree/spawnV2';
import { makeEnv } from './fakes';
import { leafHash } from '../src/proofs/merkle';

test('feedback encodes the epoch return as a fixed-point value with tags and a verifiable hash', () => {
  const a = feedbackArgs('perps.hbar-desk.hatchery.eth', 0.0525, 7, 'http://api');
  expect(a).toMatchObject({ value: 525n, decimals: 4, tag1: 'return', tag2: 'epoch-7', endpoint: 'perps.hbar-desk.hatchery.eth', uri: 'http://api/api/epochs/7/root' });
  expect(a.hash).toBe(leafHash({ agent: 'perps.hbar-desk.hatchery.eth', epoch: 7, ret: 0.0525 }));
  expect(feedbackArgs('x', -0.1, 1, 'u').value).toBe(-1000n);
  expect(feedbackArgs('x', NaN, 1, 'u').value).toBe(0n);
});

test('the rater key is generated once, kept private (0600) and reused', () => {
  const p = `${mkdtempSync(`${tmpdir()}/hatchery-rater-`)}/rater.key`;
  const k1 = ensureRaterKey(p);
  expect(k1.key).toMatch(/^0x[0-9a-f]{64}$/);
  expect(statSync(p).mode & 0o777).toBe(0o600);
  expect(ensureRaterKey(p)).toEqual(k1);
  expect(readFileSync(p, 'utf8').trim()).toBe(k1.key);
});

let env: ReturnType<typeof makeEnv>;
let given: { id: bigint; name: string; ret: number; epoch: number }[];
let failFor: string | null;
const venue = () =>
  ({
    kind: 'hedera', asset: 'HBAR', price: async () => ({ price: 0.05, stale: false }),
    value: async (a: string) => ({ usd: values[a] ?? 100, parts: { allowance: 0, usd: 0, hbar: 0 } }),
    position: async () => null, allow: async () => 'tx', registerAgent: async () => undefined, refund: async () => 'tx', deactivate: async () => undefined,
  }) as unknown as VenuePort;
let values: Record<string, number>;
const feedback: FeedbackPort = {
  give: async (id, name, ret, epoch) => { if (failFor === name) throw new Error('rpc'); given.push({ id, name, ret, epoch }); return '0xfeed'; },
};

beforeEach(async () => {
  env = makeEnv(); given = []; failFor = null; values = {};
  await initRoot(env.ctx, 1000);
  await spawnDesk(loadDesk(read(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8')), env.ctx, venue());
});
const D = 'hbar-desk.hatchery.eth';
const deps = () => ({ venues: { hedera: venue(), sepolia: venue() }, writeEns: false, feedback });

test('every epoch each registered trader gets its return posted as ERC-8004 feedback', async () => {
  const t = env.ctx.store.load()!;
  for (const i of ['spot', 'perps', 'buyer']) t.nodes[`${i}.${D}`]!.lastValue = 100;
  env.ctx.store.save(t);
  values[t.nodes[`spot.${D}`]!.evmAddress] = 110;
  const s = await runEpochV2(env.ctx, deps());
  expect(given).toHaveLength(3);
  const spot = given.find((g) => g.name === `spot.${D}`)!;
  expect(spot).toMatchObject({ epoch: 1, id: t.nodes[`spot.${D}`]!.erc8004Id });
  expect(spot.ret).toBeCloseTo(0.1, 6);
  expect(s.feedback[`spot.${D}`]).toBe('0xfeed');
});

test('a failed feedback write never breaks the epoch and is reported', async () => {
  failFor = `perps.${D}`;
  const s = await runEpochV2(env.ctx, deps());
  expect(s.epoch).toBe(1);
  expect(s.feedback[`perps.${D}`]).toBe('failed');
  expect(s.feedback[`spot.${D}`]).toBe('0xfeed');
});

test('stopped traders are not rated again and traders without an identity are skipped', async () => {
  const t = env.ctx.store.load()!;
  delete t.nodes[`buyer.${D}`]!.erc8004Id;
  env.ctx.store.save(t);
  await runEpochV2(env.ctx, deps());
  expect(given.map((g) => g.name).sort()).toEqual([`perps.${D}`, `spot.${D}`]);
});
