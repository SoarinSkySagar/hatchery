import type { FastifyInstance } from 'fastify';
import type { Venues } from '../agents/warden';
import type { Auth } from '../platform/auth';
import type { FundsService } from '../platform/funds';
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimits } from '../platform/rateLimit';
import { findByOwner, getUser, publicUser, shownError, userDir, validUsername, type Owner, type User } from '../platform/registry';
import type { SnapshotDeps } from './snapshot';
import { createTreeReader, type TreeReader } from './treeReader';

export interface PlatformApiOptions {
  /** Platform data dir: platform.json and users/<username>/. */
  dir: string;
  auth: Auth;
  /** Start a signup (see platform/signup.ts); answers 202, 400 or 409 with a body. */
  signup(owner: Owner, username: string): Promise<{ code: number; body: unknown }>;
  /** Venues for a user's live desk values in the snapshot (the user's Hedera venue reads its own root's allowances). */
  venuesFor?: (user: User) => Venues | undefined;
  sepoliaRpc?: string;
  cacheSeconds?: number;
  /** Snapshot dependency overrides (tests). */
  readerDeps?: Partial<SnapshotDeps>;
  /** Per-IP limits (default DEFAULT_RATE_LIMITS). The IP is Fastify's req.ip (honours its trustProxy setting). */
  rateLimits?: Partial<RateLimits>;
  /** Milliseconds (rate-limit windows; tests). */
  now?: () => number;
  /** Deposits and withdrawals (platform/funds.ts); without it the funds routes answer 503. */
  funds?: FundsService;
}

/** Paths of the v3 platform API. */
const PLATFORM_PATH = /^\/api\/(auth\/|me(\?|$)|signup(\?|$)|withdraw(\?|$)|users\/|u\/)/;
/** The sign-in and account paths: only the allowed origins (the site) get a CORS grant. */
const ACCOUNT_PATH = /^\/api\/(auth\/|me(\?|$)|signup(\?|$)|withdraw(\?|$))/;

/**
 * The v3 platform routes (spec "API contract"): sign-in, me, signup, and each user's tree by username. Registers on an
 * existing app (next to createApi's legacy routes) or a bare Fastify instance.
 */
export function registerPlatform(app: FastifyInstance, opts: PlatformApiOptions) {
  const { auth, dir } = opts;
  const limits = { ...DEFAULT_RATE_LIMITS, ...opts.rateLimits };
  const limiter = (k: keyof RateLimits) => new RateLimiter(limits[k][0], limits[k][1], opts.now);
  const limited = { nonce: limiter('nonce'), verify: limiter('verify'), signup: limiter('signup'), withdraw: limiter('withdraw') };
  const tooMany = (reply: { code(c: number): { send(b: unknown): unknown } }) => reply.code(429).send({ error: 'too many requests from this address; wait a little and try again' });

  // CORS, registered after createApi's hook so it decides for the platform paths. Public reads: any origin. Sign-in,
  // me and signup: only the allowed origins (the site); the signature, the origin-bound message and the token protect
  // them, CORS only keeps other sites' pages from using a visitor's browser for them.
  app.addHook('onRequest', async (req, reply) => {
    if (!PLATFORM_PATH.test(req.url)) return;
    const origin = req.headers.origin;
    const account = ACCOUNT_PATH.test(req.url);
    reply.header('access-control-allow-origin', !origin ? '*' : account ? (auth.allowedOrigin(origin) ? origin : 'null') : req.method === 'GET' ? '*' : origin);
    if (req.headers['access-control-request-private-network'] === 'true') reply.header('access-control-allow-private-network', 'true');
    reply.header('access-control-allow-methods', 'GET,POST,OPTIONS');
    reply.header('access-control-allow-headers', 'content-type,authorization');
    reply.header('vary', 'origin');
  });
  if (!app.hasRoute({ method: 'OPTIONS', url: '/*' })) {
    for (const path of ['/api/auth/*', '/api/me', '/api/signup', '/api/withdraw', '/api/users/*', '/api/u/*']) app.options(path, async (_req, reply) => reply.code(204).send());
  }

  const session = (req: { headers: Record<string, string | string[] | undefined> }) => auth.fromHeader(req.headers.authorization);

  app.get<{ Querystring: { address?: string; kind?: string } }>('/api/auth/nonce', async (req, reply) => {
    if (!limited.nonce.hit(req.ip)) return tooMany(reply);
    const r = auth.nonce(req.query.address ?? '', req.query.kind as never, req.headers.origin);
    return 'error' in r ? reply.code(r.code).send({ error: r.error }) : r;
  });

  app.post<{ Body: { message?: string; signature?: string } }>('/api/auth/verify', async (req, reply) => {
    if (!limited.verify.hit(req.ip)) return tooMany(reply);
    const r = await auth.verify(req.body ?? {}, req.headers.origin);
    if (!r.ok) return reply.code(r.code).send({ error: r.error });
    const user = findByOwner(dir, { kind: r.kind, address: r.address });
    return { token: r.token, address: r.address, kind: r.kind, ...(r.accountId ? { accountId: r.accountId } : {}), username: user?.username ?? null };
  });

  app.get('/api/me', async (req, reply) => {
    const s = session(req);
    if (!s) return reply.code(401).send({ error: 'sign in first' });
    const user = findByOwner(dir, { kind: s.k, address: s.a });
    return {
      address: s.a, kind: s.k, ...(s.h ? { accountId: s.h } : {}),
      username: user?.username ?? null,
      ...(user ? { status: user.status } : {}),
      ...(user?.error ? { error: shownError(user) } : {}),
    };
  });

  app.post<{ Body: { username?: unknown } }>('/api/signup', async (req, reply) => {
    const s = session(req);
    if (!s) return reply.code(401).send({ error: 'sign in first' });
    if (!limited.signup.hit(req.ip)) return tooMany(reply);
    const username = req.body?.username;
    if (typeof username !== 'string') return reply.code(400).send({ error: 'needs a username' });
    const owner: Owner = { kind: s.k, address: s.a, ...(s.h ? { accountId: s.h } : {}) };
    const r = await opts.signup(owner, username);
    return reply.code(r.code).send(r.body);
  });

  const userOf = (username: string): User | null => (validUsername(username) ? getUser(dir, username) : null);

  app.get<{ Params: { username: string } }>('/api/users/:username', async (req, reply) => {
    const u = userOf(req.params.username);
    return u ? publicUser(u) : reply.code(404).send({ error: 'unknown user' });
  });

  // One reader (and snapshot cache) per user tree, made when the tree is first read after it is ready
  const readers = new Map<string, TreeReader>();
  const readerOf = (username: string): TreeReader | null => {
    const u = userOf(username);
    if (!u || u.status !== 'ready' || !u.rootAccountId) return null;
    let r = readers.get(username);
    if (!r) {
      r = createTreeReader({
        dataDir: userDir(dir, username), rootAccountId: u.rootAccountId, sepoliaRpc: opts.sepoliaRpc,
        cacheSeconds: opts.cacheSeconds, venues: opts.venuesFor?.(u), deps: opts.readerDeps,
      });
      readers.set(username, r);
    }
    return r;
  };
  const notReady = { error: 'no such user tree, or it is not ready yet' };

  app.get<{ Params: { username: string } }>('/api/u/:username/snapshot', async (req, reply) => {
    const snap = await readerOf(req.params.username)?.snapshot();
    return snap ?? reply.code(404).send(notReady);
  });
  app.get<{ Params: { username: string; n: string } }>('/api/u/:username/epochs/:n/leaves', async (req, reply) => {
    const r = readerOf(req.params.username)?.leaves(req.params.n);
    return r ? reply.code(r.code).send(r.body) : reply.code(404).send(notReady);
  });
  app.get<{ Params: { username: string; leafId: string } }>('/api/u/:username/proofs/:leafId', async (req, reply) => {
    const r = readerOf(req.params.username)?.proof(req.params.leafId);
    return r ? reply.code(r.code).send(r.body) : reply.code(404).send(notReady);
  });

  // ---- deposits and withdrawals (deposit model) ----
  const noFunds = { error: 'deposits and withdrawals are not available on this server' };

  app.get<{ Params: { username: string } }>('/api/u/:username/funds', async (req, reply) => {
    if (!opts.funds) return reply.code(503).send(noFunds);
    const u = userOf(req.params.username);
    if (!u || !u.rootAccountId) return reply.code(404).send({ error: 'no such user, or their root agent has no account yet' });
    try {
      return await opts.funds.funds(u);
    } catch {
      // chain errors can carry the RPC URL (and its key): never sent
      return reply.code(502).send({ error: 'could not read the balances; try again in a minute' });
    }
  });

  app.post<{ Body: { asset?: unknown; amount?: unknown; username?: unknown } }>('/api/withdraw', async (req, reply) => {
    const s = session(req);
    if (!s) return reply.code(401).send({ error: 'sign in first' });
    if (!limited.withdraw.hit(req.ip)) return tooMany(reply);
    if (!opts.funds) return reply.code(503).send(noFunds);
    const mine = findByOwner(dir, { kind: s.k, address: s.a });
    const asked = req.body?.username;
    if (asked !== undefined && asked !== mine?.username) return reply.code(403).send({ error: 'only the owner of a tree can withdraw from it' });
    if (!mine) return reply.code(403).send({ error: 'this wallet has no tree to withdraw from' });
    const r = await opts.funds.withdraw(mine, { asset: req.body?.asset, amount: req.body?.amount });
    return reply.code(r.code).send(r.body);
  });

  return app;
}
