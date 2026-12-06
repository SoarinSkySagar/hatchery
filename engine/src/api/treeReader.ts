import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dbDocOf } from '../db/install';
import { createPublicClient, formatEther, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { encodeInteropAddress } from '../ens/erc7930';
import { remainingAllowance } from '../hedera/allowances';
import { readRecent } from '../hedera/mirror';
import { IDENTITY_REGISTRY } from '../identity/erc8004';
import type { Venues } from '../agents/warden';
import { Journal } from '../proofs/journal';
import { buildTree, leafHash } from '../proofs/merkle';
import { fileStore, type TreeStore } from '../tree/store';
import { buildSnapshot, type Snapshot, type SnapshotDeps } from './snapshot';

export interface TreeReaderOptions {
  /** The tree's data directory (tree.json, journal/, dismissed.json). */
  dataDir: string;
  /** The tree root's Hedera account (owner of the HBAR allowances). */
  rootAccountId: string;
  sepoliaRpc?: string;
  /** Override for tests. */
  deps?: Partial<SnapshotDeps>;
  cacheSeconds?: number;
  /** Where the decision journal and epoch seals live (default <dataDir>/journal). */
  journalDir?: string;
  /** Venues for live desk values and positions in the snapshot. */
  venues?: Venues;
}

export type Answer = { code: 200; body: unknown } | { code: 400 | 404; body: { error: string } };

/**
 * Everything the read API serves about one tree, from its data directory: the snapshot (cached, rebuilt in the
 * background), epoch roots and leaves, and Merkle proofs. The legacy tree and every user's tree each have one.
 */
export function createTreeReader(opts: TreeReaderOptions) {
  const store: TreeStore = fileStore(opts.dataDir);
  const registryInterop = encodeInteropAddress(BigInt(sepolia.id), IDENTITY_REGISTRY);

  let fleetCfg: { hook: Hex } | null = null;
  try { fleetCfg = JSON.parse(readFileSync(new URL('../../../config/sepolia.json', import.meta.url), 'utf8')); } catch { /* optional */ }
  const pub = opts.sepoliaRpc ? createPublicClient({ chain: sepolia, transport: http(opts.sepoliaRpc) }) : null;
  const guardAbi = JSON.parse(readFileSync(new URL('../../abi/FleetGuard.json', import.meta.url), 'utf8'));

  const journal = new Journal(opts.journalDir ?? `${opts.dataDir}/journal`);
  const sealOf = (epoch: number) => journal.readSeal(epoch);

  const deps: SnapshotDeps = {
    rootAccountId: opts.rootAccountId,
    erc8004Registry: registryInterop,
    desk: opts.venues ? {
      price: (v, a) => opts.venues![v as 'hedera' | 'sepolia'].price(a as 'ETH' | 'HBAR'),
      value: async (v, addr) => (await opts.venues![v as 'hedera' | 'sepolia'].value(addr)).usd,
      position: (v, addr, a) => opts.venues![v as 'hedera' | 'sepolia'].position(addr, a as 'ETH' | 'HBAR'),
    } : undefined,
    epochs: () => Promise.all(journal.epochs().slice(-8).reverse().map(async (e) => {
      const seal = await sealOf(e);
      if (seal) return { epoch: e, root: seal.root, leaves: journal.count(e), sealed: true, hcsTx: seal.hcsTx ?? null };
      const entries = await journal.readEpoch(e);
      return { epoch: e, root: buildTree(entries.map(leafHash)).root, leaves: entries.length, sealed: false, hcsTx: null };
    })),
    remainingAllowance,
    readRecent,
    sepoliaSpentToday: async (addr) => {
      if (!pub || !fleetCfg) return 0;
      const day = BigInt(Math.floor(Date.now() / 1000 / 86400));
      return Number(formatEther((await pub.readContract({ address: fleetCfg.hook, abi: guardAbi, functionName: 'spent', args: [addr, day] })) as bigint));
    },
    ...opts.deps,
  };

  // Dismissed findings survive restarts
  const dismissedPath = `${opts.dataDir}/dismissed.json`;
  const dismissedDb = dbDocOf(dismissedPath); // database mode: a document of the tree's scope
  const dismissedText = dismissedDb ? dismissedDb.state.getDoc(dismissedDb.scope, dismissedDb.key) : existsSync(dismissedPath) ? readFileSync(dismissedPath, 'utf8') : null;
  const dismissed = new Set<string>(dismissedText ? JSON.parse(dismissedText) : []);
  deps.dismissed = () => dismissed;

  // Stale-while-revalidate: the snapshot is rebuilt in the background so requests return instantly
  let cache: { at: number; snap: Snapshot } | null = null;
  let building: Promise<Snapshot> | null = null;
  const ttl = (opts.cacheSeconds ?? 15) * 1000;
  const rebuild = (): Promise<Snapshot> => {
    const tree = store.load();
    if (!tree) return Promise.reject(new Error('tree not initialised'));
    building ??= buildSnapshot(tree, deps)
      .then((snap) => { cache = { at: Date.now(), snap }; return snap; })
      .finally(() => { building = null; });
    return building;
  };
  if (opts.cacheSeconds !== 0) void rebuild().catch(() => undefined); // warm up at start

  const epochOf = (n: string) => {
    const epoch = Number(n);
    return Number.isInteger(epoch) && epoch >= 0 ? epoch : null;
  };

  return {
    store,
    journal,
    deps,
    /** The dashboard snapshot, or null while the tree does not exist. */
    async snapshot(): Promise<Snapshot | null> {
      if (!store.load()) return null;
      if (!cache) return rebuild();
      if (Date.now() - cache.at > ttl) void rebuild().catch(() => undefined);
      return cache.snap;
    },
    /** Drop the cached snapshot (an action changed the tree). */
    invalidate() { cache = null; },
    dismiss(id: string) {
      dismissed.add(id);
      if (dismissedDb) dismissedDb.state.setDoc(dismissedDb.scope, dismissedDb.key, JSON.stringify([...dismissed]));
      else {
        mkdirSync(opts.dataDir, { recursive: true });
        writeFileSync(dismissedPath, JSON.stringify([...dismissed]));
      }
      cache = null;
    },
    /** A decision's Merkle proof against its epoch's root (sealed roots are anchored on Hedera and ENS). */
    async proof(leafId: string): Promise<Answer> {
      const m = /^e(\d+)-(\d+)$/.exec(leafId);
      if (!m) return { code: 400, body: { error: 'leaf id looks like e12-34' } };
      const epoch = Number(m[1]);
      const index = Number(m[2]);
      const entries = await journal.readEpoch(epoch);
      if (!entries[index]) return { code: 404, body: { error: 'unknown leaf' } };
      const tree = buildTree(entries.map(leafHash));
      const seal = await sealOf(epoch);
      return { code: 200, body: { leafId, epoch, entry: entries[index], leaf: leafHash(entries[index]), proof: tree.proof(index), root: tree.root, sealed: !!seal, sealedRoot: seal?.root ?? null, hcsTx: seal?.hcsTx ?? null } };
    },
    async epochRoot(n: string): Promise<Answer> {
      const epoch = epochOf(n);
      if (epoch === null) return { code: 400, body: { error: 'bad epoch' } };
      const entries = await journal.readEpoch(epoch);
      const seal = await sealOf(epoch);
      return { code: 200, body: { epoch, root: seal?.root ?? buildTree(entries.map(leafHash)).root, leaves: entries.length, sealed: !!seal, hcsTx: seal?.hcsTx ?? null } };
    },
    /** The leaves of an epoch (newest 200), so the dashboard can offer each one for verification. */
    async leaves(n: string): Promise<Answer> {
      const epoch = epochOf(n);
      if (epoch === null) return { code: 400, body: { error: 'bad epoch' } };
      const entries = await journal.readEpoch(epoch);
      return { code: 200, body: entries.map((e, i) => ({ id: `e${epoch}-${i}`, agent: e.agent, kind: e.kind, ts: e.ts, txId: e.txId ?? null })).slice(-200).reverse() };
    },
  };
}

export type TreeReader = ReturnType<typeof createTreeReader>;
