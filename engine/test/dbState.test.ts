import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PrivateKey } from '@hashgraph/sdk';
import pg from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Notary } from '../src/agents/notary';
import { createTreeReader } from '../src/api/treeReader';
import { installDb, uninstallDb } from '../src/db/install';
import { pgConfig } from '../src/db/pg';
import { DbState, type DbStateOptions } from '../src/db/state';
import { ensureRaterKey } from '../src/identity/reputation';
import { getUser, loadRegistry, reserve, updateUser, userDir } from '../src/platform/registry';
import { Journal, type JournalEntry } from '../src/proofs/journal';
import { buildTree, leafHash, verify } from '../src/proofs/merkle';
import { EnsQueue } from '../src/tree/ensQueue';
import { acquireLock } from '../src/tree/lock';
import { initUserRoot } from '../src/tree/spawn';
import { fileStore } from '../src/tree/store';
import { describeDb, freshDatabase, query, SECRET } from './dbHelper';
import { makeEnv } from './fakes';

describeDb('database mode (DATABASE_URL)', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let root: string;
  const opened: DbState[] = [];
  const open = async (o: Partial<DbStateOptions> = {}) => {
    const s = await DbState.open({ url: db.url, secret: SECRET, log: () => undefined, baseMs: 20, maxMs: 200, ...o });
    opened.push(s);
    return s;
  };
  /** Stop like the platform does: flush, then close (locks released). */
  const stop = async (s: DbState) => {
    expect(await s.flush()).toEqual({ pending: 0, failed: 0 });
    await s.close();
    uninstallDb();
  };
  const alice = () => userDir(root, 'alice');

  beforeEach(async () => {
    db = await freshDatabase();
    root = `${mkdtempSync(`${tmpdir()}/hatchery-db-`)}/data`; // never created: database mode writes no files
  });
  afterEach(async () => {
    uninstallDb();
    for (const s of opened.splice(0)) await s.close();
    await db.drop();
  });

  async function userTree() {
    const env = makeEnv();
    env.ctx.rootName = 'alice.hatchery.eth';
    env.ctx.store = fileStore(alice());
    await initUserRoot(env.ctx, 0);
    return env;
  }

  test('tree, keys, registry, ENS queue, rater key and journal survive a restart (a new store loads what the old one wrote)', async () => {
    const a = await open();
    installDb(root, a);
    const env = await userTree();
    const tree = env.ctx.store.load()!;
    (tree as unknown as { big: bigint }).big = 12_345_678_901_234_567_890n;
    env.ctx.store.save(tree);
    const key = PrivateKey.generateECDSA();
    env.ctx.store.keys.set('alice.hatchery.eth', key);
    expect(reserve(root, { kind: 'evm', address: '0xAbC' }, 'alice', 'hatchery.eth', 100).ok).toBe(true);
    updateUser(root, 'alice', { status: 'ready', rootAccountId: '0.0.9' });
    new EnsQueue(`${alice()}/ens-queue.json`).enqueue({ op: 'create', name: 'x.alice.hatchery.eth', parent: 'alice.hatchery.eth', label: 'x', records: { role: 'r' } });
    const rater = ensureRaterKey(`${root}/rater.key`);
    expect(new Journal(`${alice()}/journal`).append(tree.epoch, { agent: 'a', kind: 'decision', data: { x: 1 }, ts: 5 })).toBe(`e${tree.epoch}-0`);
    await stop(a);
    expect(existsSync(root)).toBe(false);

    const b = await open();
    installDb(root, b);
    const store = fileStore(alice());
    expect(store.load()).toEqual(tree);
    expect((store.load() as unknown as { big: bigint }).big).toBe(12_345_678_901_234_567_890n);
    expect(store.keys.get('alice.hatchery.eth').toStringRaw()).toBe(key.toStringRaw());
    expect(store.keys.has('nobody')).toBe(false);
    expect(getUser(root, 'alice')).toMatchObject({ status: 'ready', rootAccountId: '0.0.9', owner: { address: '0xAbC' } });
    expect(loadRegistry(root).byOwner).toEqual({ 'evm:0xabc': 'alice' });
    expect(new EnsQueue(`${alice()}/ens-queue.json`).size()).toBe(1);
    expect(ensureRaterKey(`${root}/rater.key`)).toEqual(rater);
    const j = new Journal(`${alice()}/journal`);
    expect(j.epoch(tree.epoch)).toEqual([{ agent: 'a', kind: 'decision', data: { x: 1 }, ts: 5 }]);
    expect(j.append(tree.epoch, { agent: 'b', kind: 'k', data: {}, ts: 6 })).toBe(`e${tree.epoch}-1`);
    expect(() => acquireLock(alice())()).not.toThrow(); // the scope lock is the platform's for its whole life
    expect(existsSync(root)).toBe(false);
  });

  test('agent keys are encrypted at rest; a wrong or missing KEY_ENCRYPTION_SECRET refuses to start', async () => {
    const a = await open();
    installDb(root, a);
    const key = PrivateKey.generateECDSA();
    fileStore(alice()).keys.set('trader.alice.hatchery.eth', key);
    const rater = ensureRaterKey(`${root}/rater.key`);
    await a.flush();
    const rows = await query(db.url, 'SELECT scope, name, encode(iv, $1) AS iv, encode(tag, $1) AS tag, encode(ciphertext, $1) AS c, encode(ciphertext, $2) AS c64 FROM agent_keys ORDER BY name', ['hex', 'escape']);
    expect(rows.map((r) => `${r.scope}/${r.name}`)).toEqual(['platform/file:rater.key', 'user:alice/trader.alice.hatchery.eth']);
    const dump = JSON.stringify(rows) + JSON.stringify(await query(db.url, 'SELECT * FROM documents'));
    expect(dump).not.toContain(key.toStringRaw());
    expect(dump).not.toContain(rater.key.slice(2));
    await stop(a);

    await expect(open({ secret: 'ab'.repeat(32) })).rejects.toThrow(/could not decrypt .* KEY_ENCRYPTION_SECRET/);
    await expect(open({ secret: undefined })).rejects.toThrow(/KEY_ENCRYPTION_SECRET is required/);
    await expect(open({ secret: 'short' })).rejects.toThrow(/64 hex/);
    const b = await open(); // the right secret still opens it (a refused start released its lock)
    installDb(root, b);
    expect(fileStore(alice()).keys.get('trader.alice.hatchery.eth').toStringRaw()).toBe(key.toStringRaw());
  });

  test('journal: the same entries give the same Merkle root as the file journal; proofs verify after a restart, read from the database', async () => {
    const entries: JournalEntry[] = [
      { agent: 'trader.alice.hatchery.eth', kind: 'action', data: { usd: 123.456789012345, side: 'buy', tiny: 1e-7, huge: 1e21, sum: 0.1 + 0.2, neg: -0 }, ts: 1_765_000_000, txId: '0.0.7@1765000000.000000001' },
      { agent: 'elder.alice.hatchery.eth', kind: 'finding', data: { z: 1, a: [3, 2, 1], nested: { b: null, a: true }, text: 'héllo "q" \\ \n ✓ 🌱' }, ts: 2 },
      { agent: 'a', kind: 'decision', data: { skipped: undefined, kept: 'yes' }, ts: 3 },
      ...Array.from({ length: 9 }, (_, i) => ({ agent: `t${i}`, kind: 'report', data: { i, r: Math.sin(i) }, ts: 10 + i })),
    ];
    const fileJ = new Journal(`${mkdtempSync(`${tmpdir()}/hatchery-fj-`)}/journal`);
    for (const e of entries) fileJ.append(4, e);
    const fileRoot = buildTree(fileJ.epoch(4).map(leafHash)).root;

    const a = await open();
    installDb(root, a);
    const env = await userTree();
    const t = env.ctx.store.load()!;
    t.epoch = 5;
    env.ctx.store.save(t);
    const j = new Journal(`${alice()}/journal`);
    for (const e of entries) j.append(4, e);
    expect(buildTree(j.epoch(4).map(leafHash)).root).toBe(fileRoot);
    const seal = await new Notary(env.ctx, j).seal(4);
    expect(seal.root).toBe(fileRoot);
    await a.flush();
    expect(a.memoryEpochs('user:alice')).not.toContain(4); // sealed and past: released once written
    expect((await j.readEpoch(4)).map(leafHash)).toEqual(fileJ.epoch(4).map(leafHash));
    await stop(a);

    const b = await open();
    installDb(root, b);
    expect(b.memoryEpochs('user:alice')).toEqual([]);
    const j2 = new Journal(`${alice()}/journal`);
    expect(() => j2.epoch(4)).toThrow(/not held in memory/);
    expect(j2.epochs()).toEqual([4]);
    expect(await j2.readSeal(4)).toEqual(seal);
    const reader = createTreeReader({ dataDir: alice(), rootAccountId: '0.0.9', cacheSeconds: 0, deps: { readRecent: async () => [] } });
    for (const i of [0, 1, 2, 7, 11]) {
      const p = (await reader.proof(`e4-${i}`)) as { code: 200; body: { leaf: `0x${string}`; proof: `0x${string}`[]; root: string; sealed: boolean; sealedRoot: string } };
      expect(p.code).toBe(200);
      expect(p.body).toMatchObject({ root: fileRoot, sealed: true, sealedRoot: fileRoot });
      expect(verify(p.body.leaf, p.body.proof, fileRoot as `0x${string}`)).toBe(true);
    }
    expect((await reader.epochRoot('4')).body).toMatchObject({ root: fileRoot, leaves: entries.length, sealed: true });
    expect(((await reader.leaves('4')).body as unknown[]).length).toBe(entries.length);
    const snap = await reader.snapshot();
    expect(snap!.epochs).toEqual([{ epoch: 4, root: fileRoot, leaves: entries.length, sealed: true, hcsTx: seal.hcsTx }]);
  });

  test('only the current and recent unsealed epochs are loaded into memory; older ones are read on demand', async () => {
    const a = await open();
    installDb(root, a);
    const env = await userTree();
    const j = new Journal(`${alice()}/journal`);
    for (const e of [1, 15, 16, 20]) for (let i = 0; i < 3; i++) j.append(e, { agent: 'a', kind: 'k', data: { e, i }, ts: i });
    await j.writeSeal({ epoch: 15, root: '0x01', leaves: 3, hcsTx: 'tx', sealedAt: 1 });
    const t = env.ctx.store.load()!;
    t.epoch = 20;
    env.ctx.store.save(t);
    await stop(a);

    const b = await open({ window: 8 });
    installDb(root, b);
    expect(b.memoryEpochs('user:alice')).toEqual([16, 20]); // 15 sealed, 1 unsealed but older than 20 - 8
    const j2 = new Journal(`${alice()}/journal`);
    expect(j2.epochs()).toEqual([1, 15, 16, 20]);
    expect(j2.count(1)).toBe(3);
    expect((await j2.readEpoch(1)).map((x) => (x.data as { i: number }).i)).toEqual([0, 1, 2]);
    expect(j2.append(1, { agent: 'late', kind: 'k', data: {}, ts: 9 })).toBe('e1-3'); // never reuses an index
    await b.flush();
    expect((await j2.readEpoch(1)).at(-1)!.agent).toBe('late');
  });

  test('rapid saves reach the database in order and the last one wins; flush waits for every queued write', async () => {
    const a = await open();
    installDb(root, a);
    const env = await userTree();
    const store = fileStore(alice());
    const j = new Journal(`${alice()}/journal`);
    const t = store.load()!;
    reserve(root, { kind: 'evm', address: '0x1' }, 'alice', 'hatchery.eth', 1);
    for (let i = 1; i <= 300; i++) {
      t.epoch = i;
      store.save(t);
      j.append(0, { agent: 'a', kind: 'k', data: { i }, ts: i });
      if (i % 50 === 0) store.keys.set(`k${i}.alice.hatchery.eth`, PrivateKey.generateECDSA());
      if (i % 30 === 0) updateUser(root, 'alice', { desks: [`d${i}`] });
    }
    expect(await a.flush()).toEqual({ pending: 0, failed: 0 });
    const [doc] = await query<{ epoch: string }>(db.url, "SELECT value->>'epoch' AS epoch FROM documents WHERE scope = 'user:alice' AND key = 'tree'");
    expect(doc!.epoch).toBe('300');
    const rows = await query<{ idx: number; i: string }>(db.url, "SELECT idx, entry->'data'->>'i' AS i FROM journal_entries WHERE scope = 'user:alice' AND epoch = 0 ORDER BY idx");
    expect(rows.map((r) => Number(r.i))).toEqual(Array.from({ length: 300 }, (_, k) => k + 1));
    expect(rows.map((r) => r.idx)).toEqual(Array.from({ length: 300 }, (_, k) => k));
    const [keys] = await query<{ n: string }>(db.url, "SELECT count(*) AS n FROM agent_keys WHERE scope = 'user:alice'");
    expect(Number(keys!.n)).toBe(6 + countKeys(env));
    const [reg] = await query<{ desks: string[] }>(db.url, "SELECT value->'users'->'alice'->'desks' AS desks FROM documents WHERE scope = 'platform' AND key = 'registry'");
    expect(reg!.desks).toEqual(['d300']);
  });

  test('a new platform can wait for the previous one to stop (a zero-downtime redeploy) and then takes the lock', async () => {
    const a = await open();
    const waits: number[] = [];
    const pending = open({ waitForLockMs: 10_000, lockRetryMs: 100, onLockWait: (n: number) => waits.push(n) });
    await new Promise((r) => setTimeout(r, 400));
    expect(waits.length).toBeGreaterThan(0); // still waiting while the old one runs
    await stop(a); // the old instance's graceful stop releases its lock
    const b = await pending;
    await stop(b);
  });

  test('waiting for the lock gives up after its limit with the clear error', async () => {
    const a = await open();
    await expect(open({ waitForLockMs: 300, lockRetryMs: 100 })).rejects.toThrow(/another Hatchery platform holds this database/);
    await stop(a);
  });

  test('advisory locks: a second platform on the same database refuses to start; a user scope held elsewhere is skipped', async () => {
    const a = await open();
    installDb(root, a);
    fileStore(userDir(root, 'bob')).save({ ...(await userTree()).ctx.store.load()!, epoch: 3 });
    await expect(open()).rejects.toThrow(/another Hatchery platform holds this database/);
    await stop(a);

    const holder = new pg.Client(pgConfig(db.url));
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(hashtext($1), hashtext($2))', ['hatchery', 'user:bob']);
      const logs: string[] = [];
      const b = await open({ log: (l) => logs.push(l) });
      installDb(root, b);
      expect(logs.join('\n')).toMatch(/scope user:bob is locked by another process/);
      expect(() => fileStore(userDir(root, 'bob'))).toThrow(/user:bob is locked by another process/);
      expect(() => acquireLock(userDir(root, 'bob'))).toThrow(/locked by another process/);
      expect(fileStore(alice()).load()).not.toBeNull(); // other scopes are served

      // a scope that appears at run time (a new signup) takes its lock with its first write; held elsewhere, it waits
      await holder.query('SELECT pg_advisory_lock(hashtext($1), hashtext($2))', ['hatchery', 'user:carol']);
      fileStore(userDir(root, 'carol')).keys.set('carol.hatchery.eth', PrivateKey.generateECDSA());
      expect(await b.flush(300)).toEqual({ pending: 1, failed: 0 });
      await holder.query('SELECT pg_advisory_unlock(hashtext($1), hashtext($2))', ['hatchery', 'user:carol']);
      expect(await b.flush(5000)).toEqual({ pending: 0, failed: 0 });
      expect(logs.join('\n')).toMatch(/user:carol: save key carol.hatchery.eth failed \(attempt 1\).*locked by another process/);
    } finally {
      await holder.end();
    }
  });
});

/** Keys initUserRoot stored for the tree's own agents (alongside the six set by the loop). */
function countKeys(env: ReturnType<typeof makeEnv>): number {
  return Object.keys(env.ctx.store.load()!.nodes).filter((n) => env.ctx.store.keys.has(n)).length;
}
