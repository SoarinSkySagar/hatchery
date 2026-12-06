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

const hbarDesk = () => loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8'));
const watchVenue = (seen: string[]) =>
  ({
    kind: 'hedera', asset: 'HBAR', registerAgent: async () => undefined, allow: async () => 'tx',
    price: async () => ({ price: 0.05, stale: false }),
    value: async (a: string) => { seen.push(a); return { usd: 100, parts: {} }; },
    remaining: async () => 0, position: async () => null,
  }) as unknown as VenuePort;
const brief = (env: ReturnType<typeof makeEnv>, cmds: string) => {
  const f = { kind: 'forecast', asset: 'HBAR', direction: 1, confidence: 0.9, horizon: 'epoch', topic: 'x', sourceHashes: [], by: 'intel', epoch: 1, ts: 1 };
  env.topics.set(cmds, [{ type: 'brief', payload: f, epoch: 1, ts: 1 }]);
};

test('a paused desk is not ticked (no research, no trading); resumed, it runs again without a restart', async () => {
  const env = makeEnv();
  const seen: string[] = [];
  const venue = watchVenue(seen);
  await initRoot(env.ctx, 1000);
  await spawnDesk(hbarDesk(), env.ctx, venue);
  const D = 'hbar-desk.hatchery.eth';
  const t = env.ctx.store.load()!;
  for (const n of Object.values(t.nodes)) {
    if (n.role === 'researcher') n.compute = 0;
    if (n.name === D || n.name.endsWith(`.${D}`)) n.status = 'paused';
  }
  env.ctx.store.save(t);
  const addr = t.nodes[`spot.${D}`]!.evmAddress;
  brief(env, t.nodes[D]!.topics.commands!);

  vi.useFakeTimers();
  const runner = new Runner(env.ctx, { chat: vi.fn(), decide: vi.fn() } as unknown as Llm, defaultRegistry(), { hedera: venue, sepolia: venue });
  runner.start(['hbar-desk']);
  await vi.advanceTimersByTimeAsync(31_000);
  expect(seen).toEqual([]); // paused: no trader of the desk runs
  expect(env.calls.filter((c) => c.startsWith('postMessage'))).toEqual([]); // nor its desk, intel or researchers

  const t2 = env.ctx.store.load()!;
  for (const n of Object.values(t2.nodes)) if (n.status === 'paused') n.status = 'active';
  env.ctx.store.save(t2);
  await vi.advanceTimersByTimeAsync(31_000);
  runner.stop();
  expect(seen).toContain(addr);
});

test('addTeam starts timers for a desk spawned while the engine runs, once', async () => {
  const env = makeEnv();
  const seen: string[] = [];
  const venue = watchVenue(seen);
  await initRoot(env.ctx, 1000);
  vi.useFakeTimers();
  const runner = new Runner(env.ctx, { chat: vi.fn(), decide: vi.fn() } as unknown as Llm, defaultRegistry(), { hedera: venue, sepolia: venue });
  runner.start([]);
  const before = vi.getTimerCount();
  await spawnDesk(hbarDesk(), env.ctx, venue);
  const t = env.ctx.store.load()!;
  for (const n of Object.values(t.nodes)) if (n.role === 'researcher') n.compute = 0;
  env.ctx.store.save(t);
  runner.addTeam('hbar-desk');
  const added = vi.getTimerCount() - before;
  expect(added).toBe(Object.values(t.nodes).filter((n) => n.team === 'hbar-desk').length);
  runner.addTeam('hbar-desk'); // no second set of timers
  expect(vi.getTimerCount() - before).toBe(added);
  brief(env, t.nodes['hbar-desk.hatchery.eth']!.topics.commands!);
  await vi.advanceTimersByTimeAsync(31_000);
  runner.stop();
  expect(seen).toContain(t.nodes['spot.hbar-desk.hatchery.eth']!.evmAddress);
});
