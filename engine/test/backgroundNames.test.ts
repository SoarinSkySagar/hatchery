import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { Runner } from '../src/agents/runner';
import { defaultRegistry } from '../src/blocks/registry';
import type { VenuePort } from '../src/evm/venues';
import type { Llm } from '../src/llm/client';
import { loadDesk } from '../src/stack/desk';
import { EnsQueue, queuedEns } from '../src/tree/ensQueue';
import { initUserRoot } from '../src/tree/spawn';
import { addResearcher, ensurePermanent, spawnDesk } from '../src/tree/spawnV2';
import { makeEnv } from './fakes';

/**
 * v3: a tree whose context has an ENS queue (the platform's user trees) writes its durable agents' names in the
 * background. Signup and desk starts only build accounts and topics; the user's engine drains the queue, and each name
 * then costs exactly one create and one records transaction (the fakes record one call per transaction).
 */
const ROOT = 'alice.hatchery.eth';
const tpl = (n: string) => readFileSync(new URL(`../../templates/${n}.yaml`, import.meta.url), 'utf8');
const venue = { kind: 'hedera', asset: 'HBAR', allow: async () => 'tx', registerAgent: async () => undefined, price: async () => ({ price: 1, stale: false }) } as unknown as VenuePort;

let env: ReturnType<typeof makeEnv>;
let q: EnsQueue;
const ensCalls = () => env.calls.filter((c) => c.startsWith('ens.'));
/** Transactions per name: creates and record writes. */
const txPerName = () => {
  const out: Record<string, { create: number; records: number }> = {};
  for (const c of ensCalls()) {
    const [op, name] = c.split(':') as [string, string];
    const e = (out[name] ??= { create: 0, records: 0 });
    if (op === 'ens.create') e.create++;
    if (op === 'ens.set') e.records++;
  }
  return out;
};
const drainAll = async () => {
  for (let i = 0; i < 10 && q.size() > 0; i++) await q.drain(env.ctx.ens, env.ctx.ensOwner, 50, 4);
};

beforeEach(() => {
  env = makeEnv();
  env.ctx.rootName = ROOT;
  env.ctx.rootAccountId = '0.0.4242';
  q = new EnsQueue(`${mkdtempSync(`${tmpdir()}/hatchery-bgn-`)}/ens-queue.json`);
  env.ctx.ensQueue = q;
  env.ctx.ens = queuedEns(env.ctx.ens, q);
});

test('a user root and its permanent agents are built with no ENS transaction; the names wait in the queue', async () => {
  await initUserRoot(env.ctx, 0);
  await ensurePermanent(env.ctx);
  expect(ensCalls()).toEqual([]);
  // the elder and the six permanent agents, plus the root agent's own records (its name exists: signup made it)
  expect(q.pending()).toEqual({ names: 7, records: 1 });
  expect(q.jobs().every((j) => j.durable)).toBe(true);
  // the Hedera side is all there
  const tree = env.ctx.store.load()!;
  for (const n of ['elder', 'warden', 'notary', 'embassy', 'gate.embassy', 'scout.embassy', 'purse.embassy']) expect(tree.nodes[`${n}.${ROOT}`]!.hederaAccountId).toMatch(/^0\.0\./);
});

test('draining the queue registers each name once and writes all its records in one transaction', async () => {
  await initUserRoot(env.ctx, 0);
  await ensurePermanent(env.ctx);
  await drainAll();
  expect(q.size()).toBe(0);
  const tx = txPerName();
  expect(tx[ROOT]).toEqual({ create: 0, records: 1 });
  for (const n of ['elder', 'warden', 'notary', 'embassy', 'gate.embassy', 'scout.embassy', 'purse.embassy']) expect(tx[`${n}.${ROOT}`]).toEqual({ create: 1, records: 1 });
  // text and the Hedera address (ENSIP-11) in the same write
  expect(env.records[`warden.${ROOT}`]!.text!.role).toBe('warden');
  expect(env.records[`warden.${ROOT}`]!.addr![2147483944]).toBe(env.ctx.store.load()!.nodes[`warden.${ROOT}`]!.evmAddress);
  // the embassy exists before its children are registered
  const calls = ensCalls();
  expect(calls.indexOf(`ens.create:embassy.${ROOT}`)).toBeLessThan(calls.indexOf(`ens.create:gate.embassy.${ROOT}`));
});

test('a desk start registers ERC-8004 identities at once and queues every name, the ENSIP-25 link inside the trader\'s records', async () => {
  await initUserRoot(env.ctx, 0);
  await ensurePermanent(env.ctx);
  await drainAll();
  env.calls.length = 0;
  await spawnDesk(loadDesk(tpl('hbar-desk')), env.ctx, venue, { capital: 0 });
  expect(ensCalls()).toEqual([]);
  expect(env.calls.filter((c) => c === 'registerAgent')).toHaveLength(3);
  const tree = env.ctx.store.load()!;
  const desk = `hbar-desk.${ROOT}`;
  const deskNames = Object.keys(tree.nodes).filter((n) => n === desk || n.endsWith(`.${desk}`));
  expect(q.pending()).toEqual({ names: deskNames.length, records: 0 });
  await drainAll();
  const tx = txPerName();
  for (const n of deskNames) expect(tx[n]).toEqual({ create: 1, records: 1 });
  const spot = tree.nodes[`spot.${desk}`]!;
  expect(spot.erc8004Id).toBeDefined();
  expect(env.records[`spot.${desk}`]!.text![env.ctx.identity.linkKey(spot.erc8004Id!)]).toBe('1');
  expect(env.records[`spot.${desk}`]!.text!['hatchery.instrument']).toBe('spot');
});

test('an added researcher is queued too', async () => {
  await initUserRoot(env.ctx, 0);
  await ensurePermanent(env.ctx);
  await spawnDesk(loadDesk(tpl('hbar-desk').replace('[news, social, smart]', '[news, social]')), env.ctx, venue, { capital: 0 });
  await drainAll();
  env.calls.length = 0;
  await addResearcher(env.ctx, 'hbar-desk', 'smart');
  expect(ensCalls()).toEqual([]);
  expect(q.jobs().some((j) => j.op === 'create' && j.name === `smart.intel.hbar-desk.${ROOT}`)).toBe(true);
});

test("the user's engine drains the queue: at once when it starts (kickEns), then every task sweep, several jobs at a time with a pipelined writer", async () => {
  await initUserRoot(env.ctx, 0);
  await ensurePermanent(env.ctx);
  const runner = new Runner(env.ctx, {} as Llm, defaultRegistry(), undefined, q);
  expect(runner.ensDrain).toEqual({ max: 2, concurrency: 1 }); // default: the delegated wallet, one at a time
  runner.ensDrain = { max: 16, concurrency: 4 };
  await runner.kickEns();
  expect(q.size()).toBe(0);
  expect(await runner.kickEns()).toEqual({ done: 0, failed: 0 });
});

test('without a queue (the legacy tree, scripts) names are still written at once', async () => {
  const e = makeEnv();
  e.ctx.rootName = ROOT;
  await initUserRoot(e.ctx, 0);
  await ensurePermanent(e.ctx);
  expect(e.calls.filter((c) => c.startsWith('ens.create'))).toHaveLength(7);
});
