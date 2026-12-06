import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { EnsQueue, queuedEns, TASK_TEXT_KEYS } from '../src/tree/ensQueue';
import type { EnsPort } from '../src/tree/ports';

let file: string;
let calls: string[];
let failNext: Set<string>;
const ens: EnsPort = {
  createSubname: async (p, l) => { const n = `${l}.${p}`; if (failNext.delete(n)) throw new Error('rpc busy'); calls.push(`create:${n}`); return n; },
  setRecords: async (n, r) => { calls.push(`records:${n}:${Object.keys(r.text ?? {}).sort().join(',')}`); },
  removeSubname: async (n, keys) => { calls.push(`remove:${n}:${(keys ?? []).length}`); },
};
const OWNER = '0x0000000000000000000000000000000000000abc' as const;
const create = (label: string, parent = 'news.intel.d.hatchery.eth') => ({ op: 'create' as const, name: `${label}.${parent}`, parent, label, records: { 'hatchery.task': 'true', role: 'debater' } });

beforeEach(() => { file = `${mkdtempSync(`${tmpdir()}/hatchery-ensq-`)}/q.json`; calls = []; failNext = new Set(); });

test('jobs run first in, first out and write the records after the name exists', async () => {
  const q = new EnsQueue(file);
  q.enqueue(create('a')); q.enqueue(create('b'));
  expect(await q.drain(ens, OWNER, 10)).toEqual({ done: 2, failed: 0 });
  expect(calls).toEqual(['create:a.news.intel.d.hatchery.eth', 'records:a.news.intel.d.hatchery.eth:hatchery.task,role', 'create:b.news.intel.d.hatchery.eth', 'records:b.news.intel.d.hatchery.eth:hatchery.task,role']);
  expect(q.size()).toBe(0);
});

test('drain does at most `max` jobs so the engine never stalls on slow Sepolia transactions', async () => {
  const q = new EnsQueue(file);
  for (const l of ['a', 'b', 'c']) q.enqueue(create(l));
  expect((await q.drain(ens, OWNER, 2)).done).toBe(2);
  expect(q.size()).toBe(1);
});

test('removing a name that was created clears its records and unregisters it', async () => {
  const q = new EnsQueue(file);
  q.enqueue(create('a'));
  await q.drain(ens, OWNER, 10);
  calls.length = 0;
  q.enqueue({ op: 'remove', name: 'a.news.intel.d.hatchery.eth' });
  await q.drain(ens, OWNER, 10);
  expect(calls).toEqual([`remove:a.news.intel.d.hatchery.eth:${TASK_TEXT_KEYS.length}`]);
});

test('a name removed before it was ever created costs nothing on-chain', async () => {
  const q = new EnsQueue(file);
  q.enqueue(create('a'));
  q.enqueue({ op: 'remove', name: 'a.news.intel.d.hatchery.eth' });
  expect(q.size()).toBe(0);
  expect(await q.drain(ens, OWNER, 10)).toEqual({ done: 0, failed: 0 });
  expect(calls).toEqual([]);
});

test('removing a name that was never queued is ignored; duplicate creates are ignored', async () => {
  const q = new EnsQueue(file);
  q.enqueue({ op: 'remove', name: 'ghost.x.hatchery.eth' });
  q.enqueue(create('a')); q.enqueue(create('a'));
  expect(q.size()).toBe(1);
});

test('a failed job goes to the back, others still run, and it is dropped after 5 attempts', async () => {
  const q = new EnsQueue(file);
  q.enqueue(create('bad')); q.enqueue(create('good'));
  failNext.add('bad.news.intel.d.hatchery.eth');
  const r = await q.drain(ens, OWNER, 10);
  expect(r).toEqual({ done: 1, failed: 1 });
  expect(q.size()).toBe(1); // bad is still queued
  for (let i = 0; i < 6; i++) { failNext.add('bad.news.intel.d.hatchery.eth'); await q.drain(ens, OWNER, 10); }
  expect(q.size()).toBe(0); // gave up after 5 attempts
});

test('the queue and what it created survive a restart', async () => {
  const q = new EnsQueue(file);
  q.enqueue(create('a'));
  await q.drain(ens, OWNER, 10);
  q.enqueue(create('b'));
  const again = new EnsQueue(file);
  expect(again.size()).toBe(1);
  calls.length = 0;
  again.enqueue({ op: 'remove', name: 'a.news.intel.d.hatchery.eth' }); // it remembers a was created
  await again.drain(ens, OWNER, 10);
  expect(calls.some((c) => c.startsWith('remove:a.'))).toBe(true);
});

test('if only the records write fails, the retry does not register the name twice', async () => {
  const q = new EnsQueue(file);
  q.enqueue(create('a'));
  let first = true;
  const flaky: EnsPort = { ...ens, setRecords: async (n, r) => { if (first) { first = false; throw new Error('busy'); } return ens.setRecords(n, r); } };
  await q.drain(flaky, OWNER, 5);
  await q.drain(flaky, OWNER, 5);
  expect(calls.filter((c) => c.startsWith('create:'))).toHaveLength(1);
  expect(calls.some((c) => c.startsWith('records:a.'))).toBe(true);
});

// ---- background names of durable agents (signup, desk start) ----

const ROOT = 'alice.hatchery.eth';
const agent = (label: string, parent = ROOT) => ({
  op: 'create' as const, name: `${label}.${parent}`, parent, label, records: { role: label }, addr: { 2147483944: '0x00000000000000000000000000000000000000a1' as const }, durable: true,
});
const recorded: Record<string, { text?: Record<string, string>; addr?: Record<number, string> }> = {};
const recording: EnsPort = {
  ...ens,
  createSubname: async (p, l) => { calls.push(`create:${l}.${p}`); return `${l}.${p}`; },
  setRecords: async (n, r) => { calls.push(`records:${n}`); recorded[n] = r as never; },
};

test('a create job writes text and addr records in one setRecords call after the name exists', async () => {
  const q = new EnsQueue(file);
  q.enqueue(agent('elder'));
  await q.drain(recording, OWNER, 10);
  expect(calls).toEqual([`create:elder.${ROOT}`, `records:elder.${ROOT}`]);
  expect(recorded[`elder.${ROOT}`]).toEqual({ text: { role: 'elder' }, addr: { 2147483944: '0x00000000000000000000000000000000000000a1' } });
});

test('a records job sets records on an existing name; it is merged into a pending create of that name', async () => {
  const q = new EnsQueue(file);
  q.enqueue({ op: 'records', name: ROOT, records: { role: 'root' }, durable: true });
  q.enqueue(agent('warden'));
  q.enqueue({ op: 'records', name: `warden.${ROOT}`, records: { 'agent-registration[x][7]': '1' } });
  expect(q.size()).toBe(2); // the second records job joined warden's create
  await q.drain(recording, OWNER, 10);
  expect(calls).toEqual([`records:${ROOT}`, `create:warden.${ROOT}`, `records:warden.${ROOT}`]);
  expect(recorded[`warden.${ROOT}`]!.text).toEqual({ role: 'warden', 'agent-registration[x][7]': '1' });
});

test('mergeIntoPending folds a later write into a queued job and says so; a name with no queued job is left to the caller', () => {
  const q = new EnsQueue(file);
  q.enqueue(agent('notary'));
  expect(q.mergeIntoPending(`notary.${ROOT}`, { text: { status: 'stopped' } })).toBe(true);
  expect(q.mergeIntoPending('other.hatchery.eth', { text: { status: 'stopped' } })).toBe(false);
  const again = new EnsQueue(file); // and it is saved
  expect(again.jobs()[0]).toMatchObject({ records: { role: 'notary', status: 'stopped' } });
});

test("a child waits for its parent's queued create, and records wait for their own name's create", async () => {
  const q = new EnsQueue(file);
  const embassy = `embassy.${ROOT}`;
  q.enqueue(agent('gate', embassy));
  q.enqueue(agent('embassy'));
  q.enqueue({ op: 'records', name: `scout.${embassy}`, records: { x: '1' } });
  q.enqueue(agent('scout', embassy));
  await q.drain(recording, OWNER, 10, 4);
  expect(calls.filter((c) => c.startsWith('create:'))[0]).toBe(`create:${embassy}`);
  expect(calls.indexOf(`records:${embassy}`)).toBeLessThan(calls.indexOf(`create:gate.${embassy}`));
  expect(calls.indexOf(`create:scout.${embassy}`)).toBeLessThan(calls.lastIndexOf(`records:scout.${embassy}`));
  expect(q.size()).toBe(0);
});

test('drain runs up to `concurrency` jobs at once', async () => {
  let running = 0;
  let peak = 0;
  const slow: EnsPort = {
    ...ens,
    createSubname: async (p, l) => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 20)); running--; return `${l}.${p}`; },
  };
  const q = new EnsQueue(file);
  for (const l of ['warden', 'notary', 'embassy', 'elder', 'extra1', 'extra2']) q.enqueue(agent(l));
  expect(await q.drain(slow, OWNER, 16, 4)).toEqual({ done: 6, failed: 0 });
  expect(peak).toBe(4);
});

test('a durable job is never dropped: it waits (backoff) and is retried until it lands', async () => {
  let t = 1000;
  const q = new EnsQueue(file, { now: () => t });
  q.enqueue(agent('warden'));
  for (let i = 0; i < 8; i++) {
    failNext.add(`warden.${ROOT}`);
    await q.drain(ens, OWNER, 10);
    failNext.clear();
    expect(await q.drain(ens, OWNER, 10)).toEqual({ done: 0, failed: 0 }); // backing off: not tried again at once
    t += 3600;
  }
  expect(q.size()).toBe(1);
  expect((await q.drain(ens, OWNER, 10)).done).toBe(1);
  expect(q.size()).toBe(0);
});

test('a retried create skips the registration when the name already exists on chain (the first send landed late)', async () => {
  let t = 1000;
  const q = new EnsQueue(file, { now: () => t });
  q.enqueue(agent('warden'));
  const onChain = new Set<string>();
  const late: EnsPort = {
    ...ens,
    createSubname: async (p, l) => { calls.push(`create:${l}.${p}`); onChain.add(`${l}.${p}`); throw new Error('timed out waiting for receipt'); },
    isRegistered: async (n) => onChain.has(n),
  };
  await q.drain(late, OWNER, 10);
  t += 3600;
  await q.drain(late, OWNER, 10);
  expect(calls).toEqual([`create:warden.${ROOT}`, `records:warden.${ROOT}:role`]);
  expect(q.size()).toBe(0);
});

test('pending() counts the queued names and record writes (signup and desk status)', () => {
  const q = new EnsQueue(file);
  q.enqueue(agent('elder'));
  q.enqueue(agent('warden'));
  q.enqueue({ op: 'records', name: ROOT, records: { role: 'root' } });
  expect(q.pending()).toEqual({ names: 2, records: 1 });
});

test('queuedEns: record writes on a name still queued join its job; others go straight to ENS', async () => {
  const q = new EnsQueue(file);
  q.enqueue(agent('notary'));
  const w = queuedEns(ens, q);
  await w.setRecords(`notary.${ROOT}`, { text: { status: 'paused' } });
  await w.setRecords(ROOT, { text: { 'hatchery.merkle': '1:x' } });
  expect(calls).toEqual([`records:${ROOT}:hatchery.merkle`]);
  expect(q.jobs()[0]).toMatchObject({ records: { role: 'notary', status: 'paused' } });
});
