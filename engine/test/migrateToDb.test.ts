import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PrivateKey } from '@hashgraph/sdk';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installDb, uninstallDb } from '../src/db/install';
import { migrateDataDir } from '../src/db/migrate';
import { DbState } from '../src/db/state';
import { ensureRaterKey } from '../src/identity/reputation';
import { loadRegistry, userDir } from '../src/platform/registry';
import { Journal } from '../src/proofs/journal';
import { buildTree, leafHash } from '../src/proofs/merkle';
import { EnsQueue } from '../src/tree/ensQueue';
import { fileStore } from '../src/tree/store';
import { describeDb, freshDatabase, query, SECRET } from './dbHelper';

/** A data directory with fake content in every file the platform keeps. */
function fakeDataDir() {
  const dir = `${mkdtempSync(`${tmpdir()}/hatchery-mig-`)}/data`;
  const keys = { alice: PrivateKey.generateECDSA().toStringRaw(), trader: PrivateKey.generateECDSA().toStringRaw(), bob: PrivateKey.generateECDSA().toStringRaw() };
  const rater = `0x${'ab'.repeat(32)}`;
  mkdirSync(`${dir}/users/alice/journal`, { recursive: true });
  mkdirSync(`${dir}/users/bob`, { recursive: true });
  const reg = {
    users: {
      alice: { username: 'alice', rootName: 'alice.hatchery.eth', owner: { kind: 'evm', address: '0xA' }, status: 'ready', rootAccountId: '0.0.5', desks: ['hbar-desk'], createdAt: 1 },
      bob: { username: 'bob', rootName: 'bob.hatchery.eth', owner: { kind: 'hedera', address: '0xB', accountId: '0.0.6' }, status: 'failed', error: 'x failed', desks: [], createdAt: 2 },
    },
    byOwner: { 'evm:0xa': 'alice', 'hedera:0xb': 'bob' },
    signups: [1, 2],
  };
  writeFileSync(`${dir}/platform.json`, JSON.stringify(reg, null, 2));
  writeFileSync(`${dir}/rater.key`, `${rater}\n`);
  const tree = { root: 'alice.hatchery.eth', epoch: 3, nodes: { 'alice.hatchery.eth': { name: 'alice.hatchery.eth', role: 'root', agentId: { $bigint: '42' }, topics: { log: '0.0.9' } } } };
  writeFileSync(`${dir}/users/alice/tree.json`, JSON.stringify(tree, null, 2));
  writeFileSync(`${dir}/users/alice/keys.json`, JSON.stringify({ 'alice.hatchery.eth': keys.alice, 'trader.alice.hatchery.eth': keys.trader }));
  writeFileSync(`${dir}/users/alice/ens-queue.json`, JSON.stringify({ jobs: [{ op: 'remove', name: 'old.alice.hatchery.eth' }], created: ['old.alice.hatchery.eth'] }));
  const lines = (e: number, n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ agent: `a${i}`, kind: 'decision', data: { e, i, f: i / 7 }, ts: 100 + i })).join('\n') + '\n';
  writeFileSync(`${dir}/users/alice/journal/epoch-1.jsonl`, lines(1, 5));
  writeFileSync(`${dir}/users/alice/journal/epoch-2.jsonl`, lines(2, 3));
  writeFileSync(`${dir}/users/alice/journal/epoch-3.jsonl`, lines(3, 2));
  writeFileSync(`${dir}/users/alice/journal/epoch-1.seal.json`, JSON.stringify({ epoch: 1, root: '0xabc', leaves: 5, hcsTx: '0.0.1@1', sealedAt: 9 }, null, 2));
  writeFileSync(`${dir}/users/bob/keys.json`, JSON.stringify({ 'bob.hatchery.eth': keys.bob }));
  return { dir, keys, rater };
}

describeDb('migrate-to-db', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  beforeEach(async () => { db = await freshDatabase(); });
  afterEach(async () => { uninstallDb(); await db.drop(); });

  test('copies a data directory into the database; running it again changes nothing; the platform then sees the same state', async () => {
    const { dir, keys, rater } = fakeDataDir();
    const first = await migrateDataDir(dir, { url: db.url, secret: SECRET });
    expect(first).toEqual({
      scopes: ['platform', 'user:alice', 'user:bob'],
      documents: { inserted: 3, kept: 0 }, // registry, alice's tree and ENS queue
      keys: { inserted: 4, kept: 0 }, // rater, alice x2, bob
      journalEntries: { inserted: 10, kept: 0 },
      seals: { inserted: 1, kept: 0 },
    });
    expect(JSON.stringify(first)).not.toMatch(/[0-9a-f]{64}/); // counts only, never key material
    const again = await migrateDataDir(dir, { url: db.url, secret: SECRET });
    expect(again).toEqual({ ...first, documents: { inserted: 0, kept: 3 }, keys: { inserted: 0, kept: 4 }, journalEntries: { inserted: 0, kept: 10 }, seals: { inserted: 0, kept: 1 } });
    const [n] = await query<{ n: string }>(db.url, 'SELECT (SELECT count(*) FROM documents) + (SELECT count(*) FROM agent_keys) + (SELECT count(*) FROM journal_entries) + (SELECT count(*) FROM seals) AS n');
    expect(Number(n!.n)).toBe(18);
    expect(JSON.stringify(await query(db.url, 'SELECT * FROM agent_keys'))).not.toContain(keys.alice);

    // the platform on the database, under a data directory that does not exist, serves what the files held
    const state = await DbState.open({ url: db.url, secret: SECRET, log: () => undefined });
    try {
      const root = `${mkdtempSync(`${tmpdir()}/hatchery-mig-root-`)}/data`;
      installDb(root, state);
      expect(loadRegistry(root)).toEqual(loadRegistry(dir)); // the source directory is outside the installed root: still files
      expect(fileStore(userDir(root, 'alice')).load()).toEqual(fileStore(userDir(dir, 'alice')).load());
      expect((fileStore(userDir(root, 'alice')).load()!.nodes['alice.hatchery.eth'] as unknown as { agentId: bigint }).agentId).toBe(42n);
      expect(fileStore(userDir(root, 'alice')).keys.get('trader.alice.hatchery.eth').toStringRaw()).toBe(keys.trader);
      expect(fileStore(userDir(root, 'bob')).keys.get('bob.hatchery.eth').toStringRaw()).toBe(keys.bob);
      expect(ensureRaterKey(`${root}/rater.key`).key).toBe(rater);
      expect(new EnsQueue(`${userDir(root, 'alice')}/ens-queue.json`).size()).toBe(1);
      const j = new Journal(`${userDir(root, 'alice')}/journal`);
      expect(j.epochs()).toEqual([1, 2, 3]);
      expect(state.memoryEpochs('user:alice')).toEqual([2, 3]); // epoch 1 is sealed: read on demand
      for (const e of [1, 2, 3]) {
        const fromFiles = new Journal(`${dir}/users/alice/journal`).epoch(e);
        expect(buildTree((await j.readEpoch(e)).map(leafHash)).root).toBe(buildTree(fromFiles.map(leafHash)).root);
      }
      expect(await j.readSeal(1)).toMatchObject({ epoch: 1, root: '0xabc', leaves: 5 });
    } finally {
      uninstallDb();
      await state.close();
    }
  });

  test('refuses to run while a platform holds the database', async () => {
    const { dir } = fakeDataDir();
    const state = await DbState.open({ url: db.url, secret: SECRET, log: () => undefined });
    try {
      await expect(migrateDataDir(dir, { url: db.url, secret: SECRET })).rejects.toThrow(/platform is running on this database/);
    } finally {
      await state.close();
    }
    await expect(migrateDataDir(dir, { url: db.url, secret: undefined })).rejects.toThrow(/KEY_ENCRYPTION_SECRET/);
  });
});
