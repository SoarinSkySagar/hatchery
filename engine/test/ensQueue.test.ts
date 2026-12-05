import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { EnsQueue, TASK_TEXT_KEYS } from '../src/tree/ensQueue';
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
