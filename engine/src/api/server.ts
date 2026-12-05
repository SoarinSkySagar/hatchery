import Fastify from 'fastify';
import { createPublicClient, http, formatEther, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { readFileSync } from 'node:fs';
import { remainingAllowance } from '../hedera/allowances';
import { readRecent } from '../hedera/mirror';
import { encodeInteropAddress } from '../ens/erc7930';
import { IDENTITY_REGISTRY } from '../identity/erc8004';
import { fileStore } from '../tree/store';
import { runEpochV2 } from '../agents/epochV2';
import type { Venues } from '../agents/warden';
import { Notary } from '../agents/notary';
import { Elder, elderFlags } from '../agents/elder';
import { heldFitness, Root, type Scorer } from '../agents/root';
import { pruneTeam } from '../tree/prune';
import type { EngineCtx } from '../tree/ports';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { Embassy } from '../embassy/embassy';
import { JobQueue } from './jobs';
import { Journal } from '../proofs/journal';
import { buildTree, leafHash } from '../proofs/merkle';
import { agentCard, buildSnapshot, type Snapshot, type SnapshotDeps } from './snapshot';

export interface ApiOptions {
  dataDir: string;
  rootAccountId: string;
  apiUrl: string;
  sepoliaRpc?: string;
  /** Override for tests. */
  deps?: Partial<SnapshotDeps>;
  cacheSeconds?: number;
  /** Where the decision journal and epoch seals live (default <dataDir>/journal). */
  journalDir?: string;
  /** The outside door: A2A card and endpoint, paid signals. Needs no keys. */
  embassy?: { ensName: string; priceTinybars?: number; mirrorTx?: (mirrorId: string) => Promise<import('../embassy/embassy').MirrorTx | null>; now?: () => number };
  /** Venues for live desk values and positions in the snapshot. */
  venues?: Venues;
  /** Turn on the action routes (epoch, prune, pause, limit, dismiss). Omit for a read-only API. */
  actions?: {
    ctx: EngineCtx;
    scorers?: Record<string, Scorer>;
    /** Venues for v2 desks; without them the epoch action only runs v1 teams. */
    venues?: Venues;
    /** When set, the epoch action seals the ended epoch's Merkle root on Hedera and ENS. */
    journal?: Journal;
    /** Names for short-lived agents are removed through this queue when the epoch retires them. */
    ensQueue?: import('../tree/ensQueue').EnsQueue;
    /** ERC-8004 reputation feedback for traders, posted each epoch. */
    feedback?: import('../identity/reputation').FeedbackPort;
    /** Browser origins allowed to trigger actions (the dashboard). Other origins are refused. */
    allowedOrigins?: string[];
    /** Optional shared secret for non-browser clients (curl): send it as x-hatchery-token. */
    token?: string;
  };
}

export function createApi(opts: ApiOptions) {
  const app = Fastify({ logger: false });
  const store = fileStore(opts.dataDir);
  const registryInterop = encodeInteropAddress(BigInt(sepolia.id), IDENTITY_REGISTRY);
  const registryCaip = `eip155:${sepolia.id}:${IDENTITY_REGISTRY}`;

  let fleetCfg: { hook: Hex } | null = null;
  try { fleetCfg = JSON.parse(readFileSync(new URL('../../../config/sepolia.json', import.meta.url), 'utf8')); } catch { /* optional */ }
  const pub = opts.sepoliaRpc ? createPublicClient({ chain: sepolia, transport: http(opts.sepoliaRpc) }) : null;
  const guardAbi = JSON.parse(readFileSync(new URL('../../abi/FleetGuard.json', import.meta.url), 'utf8'));

  const journal = new Journal(opts.journalDir ?? `${opts.dataDir}/journal`);
  const sealOf = (epoch: number) => {
    const p = journal.sealPath(epoch);
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { root: string; hcsTx: string; leaves: number }) : null;
  };

  const deps: SnapshotDeps = {
    rootAccountId: opts.rootAccountId,
    erc8004Registry: registryInterop,
    desk: opts.venues ? {
      price: (v, a) => opts.venues![v as 'hedera' | 'sepolia'].price(a as 'ETH' | 'HBAR'),
      value: async (v, addr) => (await opts.venues![v as 'hedera' | 'sepolia'].value(addr)).usd,
      position: (v, addr, a) => opts.venues![v as 'hedera' | 'sepolia'].position(addr, a as 'ETH' | 'HBAR'),
    } : undefined,
    epochs: () => journal.epochs().slice(-8).reverse().map((e) => {
      const entries = journal.epoch(e);
      const seal = sealOf(e);
      return { epoch: e, root: seal?.root ?? buildTree(entries.map(leafHash)).root, leaves: entries.length, sealed: !!seal, hcsTx: seal?.hcsTx ?? null };
    }),
    remainingAllowance,
    readRecent,
    sepoliaSpentToday: async (addr) => {
      if (!pub || !fleetCfg) return 0;
      const day = BigInt(Math.floor(Date.now() / 1000 / 86400));
      return Number(formatEther((await pub.readContract({ address: fleetCfg.hook, abi: guardAbi, functionName: 'spent', args: [addr, day] })) as bigint));
    },
    ...opts.deps,
  };

  // Stale-while-revalidate: the snapshot is rebuilt in the background so requests return instantly
  // Dismissed findings survive restarts
  const dismissedPath = `${opts.dataDir}/dismissed.json`;
  const dismissed = new Set<string>(existsSync(dismissedPath) ? JSON.parse(readFileSync(dismissedPath, 'utf8')) : []);
  deps.dismissed = () => dismissed;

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
  const current = async (): Promise<Snapshot> => {
    if (!cache) return rebuild();
    if (Date.now() - cache.at > ttl) void rebuild().catch(() => undefined);
    return cache.snap;
  };
  if (opts.cacheSeconds !== 0) void rebuild().catch(() => undefined); // warm up at start

  const allowed = new Set(opts.actions?.allowedOrigins ?? ['http://localhost:5173', 'http://127.0.0.1:5173']);
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    // Reads are public. Actions are only allowed from the dashboard origin, never from any site the user happens to visit.
    reply.header('access-control-allow-origin', req.method === 'GET' || !origin ? '*' : allowed.has(origin) ? origin : 'null');
    reply.header('access-control-allow-methods', 'GET,POST,OPTIONS');
    reply.header('access-control-allow-headers', 'content-type,x-hatchery-action,x-hatchery-token');
    reply.header('vary', 'origin');
  });
  app.options('/*', async (_req, reply) => reply.code(204).send());

  const embassy = opts.embassy
    ? new Embassy({
        store, journal, apiUrl: opts.apiUrl, rootAccountId: opts.rootAccountId, ensName: opts.embassy.ensName,
        priceTinybars: opts.embassy.priceTinybars ?? 10_000_000,
        readRecent: (t, n) => deps.readRecent(t, n),
        mirrorTx: opts.embassy.mirrorTx ?? (async (id) => {
          const r = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/transactions/${id}`);
          if (!r.ok) return null;
          const t = ((await r.json()) as { transactions?: { result: string; consensus_timestamp: string; memo_base64: string; transfers: { account: string; amount: number }[] }[] }).transactions?.[0];
          return t ? { result: t.result, ts: Number(t.consensus_timestamp.split('.')[0]), memo: Buffer.from(t.memo_base64 ?? '', 'base64').toString(), transfers: t.transfers } : null;
        }),
        now: opts.embassy.now ?? (() => Math.floor(Date.now() / 1000)),
        quote: opts.venues ? async (a) => ({ asset: a, ...(await opts.venues!.hedera.price(a)) }) : undefined,
      })
    : null;
  if (embassy) {
    app.get('/.well-known/agent-card.json', async () => embassy.card());
    app.post('/a2a', async (req) => embassy.handle(req.body as never));
    app.get<{ Params: { desk: string } }>('/signals/:desk', async (req, reply) => {
      let payment: { txId: string; nonce: string } | undefined;
      const h = req.headers['x-payment'];
      if (typeof h === 'string') {
        try { payment = JSON.parse(Buffer.from(h, 'base64').toString()); } catch { return reply.code(400).send({ error: 'bad X-PAYMENT header' }); }
      }
      const r = await embassy.paidSignal(req.params.desk, payment);
      return reply.code(r.status).send(r.body);
    });
  }

  /** A decision's Merkle proof against its epoch's root (sealed roots are anchored on Hedera and ENS). */
  app.get<{ Params: { leafId: string } }>('/api/proofs/:leafId', async (req, reply) => {
    const m = /^e(\d+)-(\d+)$/.exec(req.params.leafId);
    if (!m) return reply.code(400).send({ error: 'leaf id looks like e12-34' });
    const epoch = Number(m[1]);
    const index = Number(m[2]);
    const entries = journal.epoch(epoch);
    if (!entries[index]) return reply.code(404).send({ error: 'unknown leaf' });
    const tree = buildTree(entries.map(leafHash));
    const seal = sealOf(epoch);
    return { leafId: req.params.leafId, epoch, entry: entries[index], leaf: leafHash(entries[index]), proof: tree.proof(index), root: tree.root, sealed: !!seal, sealedRoot: seal?.root ?? null, hcsTx: seal?.hcsTx ?? null };
  });

  app.get<{ Params: { n: string } }>('/api/epochs/:n/root', async (req, reply) => {
    const epoch = Number(req.params.n);
    if (!Number.isInteger(epoch) || epoch < 0) return reply.code(400).send({ error: 'bad epoch' });
    const entries = journal.epoch(epoch);
    const seal = sealOf(epoch);
    return { epoch, root: seal?.root ?? buildTree(entries.map(leafHash)).root, leaves: entries.length, sealed: !!seal, hcsTx: seal?.hcsTx ?? null };
  });

  /** The leaves of an epoch (newest 200), so the dashboard can offer each one for verification. */
  app.get<{ Params: { n: string } }>('/api/epochs/:n/leaves', async (req, reply) => {
    const epoch = Number(req.params.n);
    if (!Number.isInteger(epoch) || epoch < 0) return reply.code(400).send({ error: 'bad epoch' });
    const entries = journal.epoch(epoch);
    return entries.map((e, i) => ({ id: `e${epoch}-${i}`, agent: e.agent, kind: e.kind, ts: e.ts, txId: e.txId ?? null })).slice(-200).reverse();
  });

  app.get('/health', async () => ({ ok: true }));

  app.get('/api/snapshot', async (_req, reply) => {
    if (!store.load()) return reply.code(404).send({ error: 'tree not initialised' });
    return current();
  });

  /** The tree without any key material (keys live in a separate file and are never read here). */
  app.get('/tree', async (_req, reply) => {
    const tree = store.load();
    if (!tree) return reply.code(404).send({ error: 'tree not initialised' });
    return JSON.parse(JSON.stringify(tree, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  });

  app.get<{ Params: { file: string } }>('/agents/:file', async (req, reply) => {
    const name = req.params.file.replace(/\.json$/, '');
    const tree = store.load();
    const node = tree?.nodes[name];
    if (!tree || !node) return reply.code(404).send({ error: 'unknown agent' });
    return agentCard(node, tree, opts.apiUrl, registryCaip);
  });

  app.get<{ Params: { name: string } }>('/agents/:name/log', async (req, reply) => {
    const node = store.load()?.nodes[req.params.name];
    if (!node) return reply.code(404).send({ error: 'unknown agent' });
    const msgs = await deps.readRecent(node.topics.log, 50);
    return msgs.map((m) => ({ seq: m.seq, ts: m.ts, entry: m.json }));
  });

  if (opts.actions) registerActions();

  function registerActions() {
    const a = opts.actions!;
    const queue = new JobQueue(30, () => { cache = null; });
    const guard = (req: { headers: Record<string, string | string[] | undefined> }): string | null => {
      const token = req.headers['x-hatchery-token'];
      if (a.token && token === a.token) return null;
      const origin = req.headers.origin as string | undefined;
      if (!origin || !allowed.has(origin)) return 'actions are only accepted from the dashboard origin (or with the admin token)';
      if (req.headers['x-hatchery-action'] !== '1') return 'missing x-hatchery-action header';
      return null;
    };
    const root = () => new Root(a.ctx, { scorers: { pnl: heldFitness, health: heldFitness, ...(a.scorers ?? {}) }, flags: elderFlags(a.ctx) });
    const live = (team: string) => {
      const n = a.ctx.store.load()?.nodes[`${team}.${a.ctx.rootName}`];
      return n && n.status !== 'pruned' ? n : null;
    };

    const route = <P extends object>(path: string, run: (req: { params: P; body: Record<string, unknown> }) => { type: string; label: string; fn: () => Promise<unknown> } | { error: string }) =>
      app.post<{ Params: P; Body: Record<string, unknown> }>(path, async (req, reply) => {
        const denied = guard(req);
        if (denied) return reply.code(403).send({ error: denied });
        if (queue.list().filter((j) => j.state === 'queued').length >= 5) return reply.code(429).send({ error: 'too many queued actions' });
        const r = run({ params: req.params as P, body: (req.body ?? {}) as Record<string, unknown> });
        if ('error' in r) return reply.code(400).send({ error: r.error });
        return reply.code(202).send(queue.enqueue(r.type, r.label, r.fn));
      });

    route('/api/actions/epoch', ({ body }) => {
      const scores = body.scores as Record<string, number> | undefined;
      return {
        type: 'epoch', label: 'Run epoch',
        fn: async () => {
          await new Elder(a.ctx).tick();
          const tree = a.ctx.store.load()!;
          const hasV1 = Object.values(tree.nodes).some((n) => n.role === 'lead' && n.status !== 'pruned');
          const hasDesks = !!a.venues && Object.values(tree.nodes).some((n) => n.role === 'desk' && n.status === 'active');
          const r = scores ? new Root(a.ctx, { scorers: { pnl: async (t) => scores[t] ?? 0, health: async (t) => scores[t] ?? 0 }, flags: elderFlags(a.ctx) }) : root();
          const v1 = hasV1 || !hasDesks ? await r.runEpoch() : null;
          const v2 = hasDesks ? await runEpochV2(a.ctx, { venues: a.venues!, advanceEpoch: !v1, ensQueue: a.ensQueue, feedback: a.feedback }) : null;
          const sealed = a.journal ? await new Notary(a.ctx, a.journal).seal(tree.epoch) : null; // the epoch that just ended
          return { v1, v2, sealed };
        },
      };
    });
    route<{ label: string }>('/api/actions/teams/:label/prune', ({ params }) =>
      live(params.label) ? { type: 'prune', label: `Prune ${params.label}`, fn: () => pruneTeam(params.label, a.ctx) } : { error: `no live team "${params.label}"` });
    route<{ label: string }>('/api/actions/teams/:label/pause', ({ params }) =>
      live(params.label)?.status === 'active' ? { type: 'pause', label: `Pause ${params.label}`, fn: () => root().pauseTeam(params.label, 'paused from the dashboard') } : { error: `no active team "${params.label}"` });
    route<{ label: string }>('/api/actions/teams/:label/limit', ({ params, body }) => {
      const limit = Number(body.limit);
      return live(params.label)?.status === 'active' && Number.isInteger(limit) && limit > 0
        ? { type: 'limit', label: `Set ${params.label} limit to ${limit}`, fn: () => root().setTeamLimit(params.label, limit) }
        : { error: 'needs an active team and a whole-number limit' };
    });

    app.post<{ Params: { id: string } }>('/api/actions/findings/:id/dismiss', async (req, reply) => {
      const denied = guard(req);
      if (denied) return reply.code(403).send({ error: denied });
      if (!/^f-\d+$/.test(req.params.id)) return reply.code(400).send({ error: 'bad finding id' });
      dismissed.add(req.params.id);
      mkdirSync(opts.dataDir, { recursive: true });
      writeFileSync(dismissedPath, JSON.stringify([...dismissed]));
      cache = null;
      return { ok: true };
    });

    app.get('/api/jobs', async () => ({ busy: queue.busy(), jobs: queue.list() }));
    app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => queue.get(req.params.id) ?? reply.code(404).send({ error: 'unknown job' }));
  }

  return app;
}
