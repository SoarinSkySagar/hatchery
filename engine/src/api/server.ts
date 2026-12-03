import Fastify from 'fastify';
import { createPublicClient, http, formatEther, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { readFileSync } from 'node:fs';
import { remainingAllowance } from '../hedera/allowances';
import { readRecent } from '../hedera/mirror';
import { encodeInteropAddress } from '../ens/erc7930';
import { IDENTITY_REGISTRY } from '../identity/erc8004';
import { fileStore } from '../tree/store';
import { Elder, elderFlags } from '../agents/elder';
import { heldFitness, Root, type Scorer } from '../agents/root';
import { pruneTeam } from '../tree/prune';
import type { EngineCtx } from '../tree/ports';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { JobQueue } from './jobs';
import { agentCard, buildSnapshot, type Snapshot, type SnapshotDeps } from './snapshot';

export interface ApiOptions {
  dataDir: string;
  rootAccountId: string;
  apiUrl: string;
  sepoliaRpc?: string;
  /** Override for tests. */
  deps?: Partial<SnapshotDeps>;
  cacheSeconds?: number;
  /** Turn on the action routes (epoch, prune, pause, limit, dismiss). Omit for a read-only API. */
  actions?: {
    ctx: EngineCtx;
    scorers?: Record<string, Scorer>;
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

  const deps: SnapshotDeps = {
    rootAccountId: opts.rootAccountId,
    erc8004Registry: registryInterop,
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
          const r = scores ? new Root(a.ctx, { scorers: { pnl: async (t) => scores[t] ?? 0, health: async (t) => scores[t] ?? 0 }, flags: elderFlags(a.ctx) }) : root();
          return r.runEpoch();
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
