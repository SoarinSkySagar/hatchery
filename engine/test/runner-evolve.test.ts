import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { Runner } from '../src/agents/runner';
import { defaultRegistry } from '../src/blocks/registry';
import type { VenuePort } from '../src/evm/venues';
import type { Llm } from '../src/llm/client';
import { loadDesk } from '../src/stack/desk';
import { initRoot } from '../src/tree/spawn';
import { spawnDesk } from '../src/tree/spawnV2';
import { makeEnv } from './fakes';

afterEach(() => vi.useRealTimers());

test('a durable trader that was stopped at start is ticked once it is active again', async () => {
  const env = makeEnv();
  const seen: string[] = [];
  const venue = {
    kind: 'hedera', asset: 'HBAR', registerAgent: async () => undefined, allow: async () => 'tx',
    price: async () => ({ price: 0.05, stale: false }),
    value: async (a: string) => { seen.push(a); return { usd: 100, parts: {} }; },
    remaining: async () => 0, position: async () => null,
  } as unknown as VenuePort;
  await initRoot(env.ctx, 1000);
  await spawnDesk(loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8')), env.ctx, venue);
  const SPOT = 'spot.hbar-desk.hatchery.eth';
  const t = env.ctx.store.load()!;
  t.nodes[SPOT]!.status = 'stopped';
  for (const n of Object.values(t.nodes)) if (n.role === 'researcher') n.compute = 0; // no network reads in this test
  env.ctx.store.save(t);
  const addr = t.nodes[SPOT]!.evmAddress;

  vi.useFakeTimers();
  const runner = new Runner(env.ctx, { chat: vi.fn(), decide: vi.fn() } as unknown as Llm, defaultRegistry(), { hedera: venue, sepolia: venue });
  runner.start(['hbar-desk']);
  await vi.advanceTimersByTimeAsync(31_000);
  expect(seen).not.toContain(addr); // stopped: never ticked

  const t2 = env.ctx.store.load()!;
  t2.nodes[SPOT]!.status = 'active'; // reborn by an epoch
  env.ctx.store.save(t2);
  const cmds = t2.nodes['hbar-desk.hatchery.eth']!.topics.commands!;
  const f = { kind: 'forecast', asset: 'HBAR', direction: 1, confidence: 0.9, horizon: 'epoch', topic: 'x', sourceHashes: [], by: 'intel', epoch: 1, ts: 1 };
  env.topics.set(cmds, [...(env.topics.get(cmds) ?? []), { type: 'brief', payload: f, epoch: 1, ts: 1 }]);
  await vi.advanceTimersByTimeAsync(31_000);
  runner.stop();
  expect(seen).toContain(addr);
});
