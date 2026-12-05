import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { createApi } from '../src/api/server';
import { Notary } from '../src/agents/notary';
import { Journal } from '../src/proofs/journal';
import { buildTree, canonicalJson, leafHash, verify } from '../src/proofs/merkle';
import { initRoot } from '../src/tree/spawn';
import { fileStore } from '../src/tree/store';
import { mulberry32 } from '../src/policy/mutate';
import { makeEnv } from './fakes';

const leaves = (n: number) => Array.from({ length: n }, (_, i) => leafHash({ i, kind: 'decision' }));

test('every leaf of trees of every size verifies against the root', () => {
  for (let n = 1; n <= 17; n++) {
    const ls = leaves(n);
    const t = buildTree(ls);
    for (let i = 0; i < n; i++) expect(verify(ls[i]!, t.proof(i), t.root)).toBe(true);
  }
});

test('a tampered leaf, a tampered proof or the wrong root fails', () => {
  const ls = leaves(7);
  const t = buildTree(ls);
  expect(verify(leafHash({ i: 99 }), t.proof(3), t.root)).toBe(false);
  expect(verify(ls[3]!, t.proof(4), t.root)).toBe(false);
  expect(verify(ls[3]!, t.proof(3), buildTree(leaves(8)).root)).toBe(false);
});

test('canonical JSON ignores key order at every depth', () => {
  expect(canonicalJson({ b: 1, a: { d: 2, c: [{ y: 1, x: 2 }] } })).toBe(canonicalJson({ a: { c: [{ x: 2, y: 1 }], d: 2 }, b: 1 }));
  expect(leafHash({ b: 1, a: 2 })).toBe(leafHash({ a: 2, b: 1 }));
  expect(leafHash({ a: 1 })).not.toBe(leafHash({ a: 2 }));
});

test('a single leaf is its own root and an empty epoch has a fixed root', () => {
  const [l] = leaves(1);
  expect(buildTree([l!]).root).toBe(l);
  expect(buildTree([l!]).proof(0)).toEqual([]);
  expect(buildTree([]).root).toMatch(/^0x[0-9a-f]{64}$/);
  expect(() => buildTree([]).proof(0)).toThrow();
});

test('random trees: 200 seeded cases all verify and none verify a wrong index', () => {
  const rng = mulberry32(5);
  for (let k = 0; k < 200; k++) {
    const n = 1 + Math.floor(rng() * 40);
    const ls = Array.from({ length: n }, () => leafHash({ r: rng() }));
    const t = buildTree(ls);
    const i = Math.floor(rng() * n);
    expect(verify(ls[i]!, t.proof(i), t.root)).toBe(true);
    if (n > 1) expect(verify(ls[i]!, t.proof((i + 1) % n), t.root)).toBe(false);
  }
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(`${tmpdir()}/hatchery-journal-`); });

test('the journal hands out sequential leaf ids per epoch and survives a restart', () => {
  const j = new Journal(dir);
  expect(j.append(1, { agent: 'a', kind: 'decision', data: { x: 1 }, ts: 1 })).toBe('e1-0');
  expect(j.append(1, { agent: 'b', kind: 'action', data: {}, ts: 2, txId: '0.0.1@2' })).toBe('e1-1');
  expect(j.append(2, { agent: 'a', kind: 'decision', data: {}, ts: 3 })).toBe('e2-0');
  const again = new Journal(dir);
  expect(again.epoch(1)).toHaveLength(2);
  expect(again.append(1, { agent: 'c', kind: 'report', data: {}, ts: 4 })).toBe('e1-2');
  expect(again.entry('e1-1')!.txId).toBe('0.0.1@2');
});

test('the notary seals an epoch: posts the root to the root log, writes ENS, stores the seal, and is idempotent', async () => {
  const env = makeEnv();
  await initRoot(env.ctx, 1000);
  const j = new Journal(dir);
  for (let i = 0; i < 5; i++) j.append(3, { agent: 'a', kind: 'decision', data: { i }, ts: i });
  const n = new Notary(env.ctx, j);
  const seal = await n.seal(3);
  expect(seal.leaves).toBe(5);
  expect(seal.root).toMatch(/^0x[0-9a-f]{64}$/);
  const rootLog = env.ctx.store.load()!.nodes['hatchery.eth']!.topics.log;
  expect(env.topics.get(rootLog)!.some((m) => (m as { kind?: string }).kind === 'seal')).toBe(true);
  expect(env.records['hatchery.eth']!.text!['hatchery.merkle']).toBe(`3:${seal.root}`);
  const again = await n.seal(3);
  expect(again.root).toBe(seal.root);
  expect(env.topics.get(rootLog)!.filter((m) => (m as { kind?: string }).kind === 'seal')).toHaveLength(1);
  expect(existsSync(`${dir}/epoch-3.seal.json`)).toBe(true);
});

test('the proof endpoint returns a path that verifies against the sealed root', async () => {
  const env = makeEnv();
  env.ctx.store = fileStore(dir);
  await initRoot(env.ctx, 1000);
  const j = new Journal(`${dir}/journal`);
  const id = j.append(2, { agent: 'trader.x', kind: 'action', data: { usd: 5 }, ts: 9, txId: '0.0.7@9' });
  for (let i = 0; i < 6; i++) j.append(2, { agent: 'a', kind: 'decision', data: { i }, ts: i });
  await new Notary(env.ctx, j).seal(2);
  const api = createApi({ dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://x', deps: { readRecent: async () => [] } });
  const p = (await api.inject(`/api/proofs/${id}`)).json();
  expect(p).toMatchObject({ leafId: id, epoch: 2, sealed: true, entry: { agent: 'trader.x', txId: '0.0.7@9' } });
  expect(verify(p.leaf, p.proof, p.root)).toBe(true);
  expect(p.leaf).toBe(leafHash(p.entry));
  const r = (await api.inject('/api/epochs/2/root')).json();
  expect(r).toMatchObject({ epoch: 2, root: p.root, leaves: 7, sealed: true });
  const leavesList = (await api.inject('/api/epochs/2/leaves')).json();
  expect(leavesList).toHaveLength(7);
  expect(leavesList.find((l: { id: string }) => l.id === id)).toMatchObject({ agent: 'trader.x', kind: 'action', txId: '0.0.7@9' });
  expect((await api.inject('/api/proofs/e9-0')).statusCode).toBe(404);
  expect((await api.inject('/api/proofs/nope')).statusCode).toBe(400);
});

test('an epoch that is not sealed yet returns a provisional proof marked unsealed', async () => {
  const env = makeEnv();
  env.ctx.store = fileStore(dir);
  await initRoot(env.ctx, 1000);
  const j = new Journal(`${dir}/journal`);
  const id = j.append(5, { agent: 'a', kind: 'decision', data: {}, ts: 1 });
  const api = createApi({ dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://x', deps: { readRecent: async () => [] } });
  const p = (await api.inject(`/api/proofs/${id}`)).json();
  expect(p.sealed).toBe(false);
  expect(verify(p.leaf, p.proof, p.root)).toBe(true);
});

void readFileSync;

test('the browser verifier in web/ computes the same leaf hashes and accepts the same proofs as the engine', async () => {
  const web = await import('../../web/src/lib/merkle');
  const entries = Array.from({ length: 13 }, (_, i) => ({ agent: `a${i}`, kind: 'action', data: { z: i, a: { y: [1, 2, { b: 1, a: 2 }] } }, ts: i, txId: i % 2 ? '0.0.1@2' : undefined }));
  const ls = entries.map(leafHash);
  expect(entries.map((e) => web.leafHash(e))).toEqual(ls);
  const t = buildTree(ls);
  for (let i = 0; i < ls.length; i++) {
    expect(web.verifyPath(ls[i]!, t.proof(i), t.root)).toBe(true);
    expect(web.verifyPath(web.leafHash({ forged: i }), t.proof(i), t.root)).toBe(false);
  }
});
