import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { Notary } from '../src/agents/notary';
import { runEpochV2 } from '../src/agents/epochV2';
import { Runner } from '../src/agents/runner';
import { registerPlatform } from '../src/api/platform';
import { createApi } from '../src/api/server';
import { defaultRegistry } from '../src/blocks/registry';
import { installDb } from '../src/db/install';
import { DbState } from '../src/db/state';
import { createEnsReader } from '../src/ens/ensAdapter';
import { readEnv } from '../src/env';
import { hederaIO, makeVenue, sepoliaIO, type VenuePort } from '../src/evm/venues';
import { createRater, ensureRaterKey, fundRater, keepFunded } from '../src/identity/reputation';
import { createLlm } from '../src/llm/client';
import { Keeper, keeperMinutes } from '../src/market/keeper';
import { liveKeeperChains } from '../src/market/live';
import { Auth, originsFromEnv } from '../src/platform/auth';
import { loadDeskTemplate } from '../src/platform/templates';
import { makeSmartMoney, type SmartAccount } from '../src/research/smartMoney';
import { makeWhales } from '../src/research/whales';
import { readFileSync } from 'node:fs';
import { desksService, recoverDeskJobs, type DeskTemplate } from '../src/platform/desks';
import { hederaTraders, rootFreeUsd, sepoliaFuel, sepoliaRootFreeUsd, sepoliaTraders, USER_FEE_TARGET, userFuel } from '../src/platform/funds';
import { liveFunds, liveFundsChain, liveHbarPort, liveSepoliaChain, liveSepoliaSenders, liveSignupDeps, userSepoliaRoot } from '../src/platform/live';
import { loadDesk } from '../src/stack/desk';
import { loadFleetConfig } from '../src/evm/fleet';
import { loadHederaConfig } from '../src/evm/hederaEvm';
import type { EngineCtx } from '../src/tree/ports';
import { Journal } from '../src/proofs/journal';
import type { LogEntry } from '../src/messages/schema';
import { getUser, loadRegistry, userDir, type User } from '../src/platform/registry';
import { recoverInterrupted, signupService } from '../src/platform/signup';
import { MAX_LEVERAGE } from '../src/traders/common';
import { buildLiveCtx, ENS_WRITER_PIPELINE, type UserRoot } from '../src/tree/ctx';
import { resolveEnsWriter } from '../src/ens/writer';
import { fileStore } from '../src/tree/store';

/**
 * v3 platform: one process for the API (legacy read-only routes + the platform routes), the price keeper, signup jobs
 * and every ready user's engine (runner, epochs, seals). Each user's data directory has exactly one writer: signup
 * writes it until the user is `ready`, then only that user's engine does.
 * usage: tsx scripts/platform.ts [--epoch-min 30] [--keeper-min 3]
 */
const arg = (name: string, def: number) => (process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : def);
const epochMin = arg('--epoch-min', 30);
// capped below the price staleness limit: a 15-minute keeper left every price stale at the moment it was due
const keeperAsked = arg('--keeper-min', 3);
const { minutes: keeperMin, capped: keeperCapped } = keeperMinutes(keeperAsked);
if (keeperCapped) console.error(`[keeper] --keeper-min ${keeperAsked} would let prices go stale between rounds; using ${keeperMin}`);
const COOLDOWN_SEC = 600;
const RESCAN_SEC = 30;
const evolve = { probationSec: 60 * 60, idleSec: 120 * 60 };

const env = readEnv();
if (!env.PLATFORM_SECRET || env.PLATFORM_SECRET.length < 16) throw new Error('PLATFORM_SECRET is required, 16 characters or more (it signs the session tokens)');
const port = Number(env.PORT ?? (new URL(env.API_URL ?? 'http://localhost:8787').port || 8787));
const host = env.HOST ?? '127.0.0.1';
const dataDir = env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname;
const apiUrl = env.API_URL ?? `http://localhost:${port}`;
const STOP_WAIT_MS = 120_000; // how long a stop waits for running epochs, seals and the signup job
const FLUSH_WAIT_MS = 60_000; // then how long it waits for the database to take every queued write

// State: with DATABASE_URL everything lives in Postgres (the container keeps nothing on disk; a restart or redeploy
// loses nothing); without it, the files under the data directory as before. KEY_ENCRYPTION_SECRET (64 hex) encrypts
// the agent keys in the database; the platform refuses to start without it, or when another platform holds the database.
// A zero-downtime redeploy (Render) starts this instance while the previous one still holds the database lock, and only
// stops the previous one once this one answers its health check. So: answer /health at once from a placeholder server,
// wait for the lock (the old instance's graceful stop releases it), then hand the port to the real API.
let placeholder: import('node:http').Server | null = null;
if (env.DATABASE_URL) {
  const { createServer } = await import('node:http');
  placeholder = createServer((req, res) => {
    const health = req.url === '/health';
    res.writeHead(health ? 200 : 503, { 'content-type': 'application/json', 'retry-after': '10' });
    res.end(JSON.stringify(health ? { ok: true, starting: true } : { error: 'the platform is starting, try again in a few seconds' }));
  });
  await new Promise<void>((r) => placeholder!.listen(port, host, r));
}
const db = env.DATABASE_URL
  ? await DbState.open({
    url: env.DATABASE_URL, secret: env.KEY_ENCRYPTION_SECRET, waitForLockMs: 20 * 60_000,
    onLockWait: (n) => { if (n === 1 || n % 12 === 0) console.log('[platform] waiting for the previous instance to stop and release the database lock…'); },
  })
  : null;
if (placeholder) {
  placeholder.closeAllConnections(); // a kept-alive health-check connection would otherwise hold close() open
  await new Promise<void>((r) => placeholder!.close(() => r()));
}
if (db) installDb(dataDir, db);
console.log(db ? '[platform] state in Postgres (DATABASE_URL); nothing is written to the data directory' : `[platform] state in files under ${dataDir}`);

// ENS writer (scripts/ens-writer-setup.ts): ENS_WRITER_KEY or the saved key signs every ENS write, pipelined, once it
// holds its roles on the platform name's registry and resolver; otherwise the platform wallet writes ENS as before
const ensWriter = await resolveEnsWriter(env, dataDir);
if (ensWriter) env.ENS_WRITER_KEY = ensWriter;
else delete env.ENS_WRITER_KEY;
// ENS jobs per drain: many, several at once with the writer (its own wallet); a couple with the delegated platform wallet
const ensDrain = ensWriter ? { max: 16, concurrency: ENS_WRITER_PIPELINE } : { max: 2, concurrency: 1 };

const interrupted = recoverInterrupted(dataDir);
if (interrupted.length) console.log(`[platform] signups interrupted by the last stop, marked failed (owners can retry): ${interrupted.join(', ')}`);
const deskJobs = recoverDeskJobs(dataDir);
if (deskJobs.length) console.log(`[platform] desk starts interrupted by the last stop, marked failed (owners can start again): ${deskJobs.join(', ')}`);

// ---- shared by every user ----
const llm = createLlm(
  { baseUrl: env.LLM_BASE_URL!, apiKey: env.LLM_API_KEY!, model: env.LLM_MODEL! },
  env.LLM_FALLBACK_API_KEY ? { baseUrl: env.LLM_FALLBACK_BASE_URL!, apiKey: env.LLM_FALLBACK_API_KEY, model: env.LLM_FALLBACK_MODEL! } : undefined,
  fetch,
  { minGapMs: 1500, maxConcurrent: 3 }, // every user's desks share the free-tier model quota
);
const rater = ensureRaterKey(`${dataDir}/rater.key`);
await fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address });
// topped up before ratings while running (at most once a minute), not only at start
const feedback = keepFunded(
  createRater({ rpcUrl: env.SEPOLIA_RPC_URL!, raterKey: rater.key, apiUrl }),
  () => fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address }),
);
// Deposit model: each user's root pays its traders' fee HBAR and its free tUSD joins the money split
const hbarPort = liveHbarPort();
const fundsChain = liveFundsChain();
// eth-desk money: each user's own Sepolia root wallet (made at their first ETH desk start) pays its traders' gas and
// its free tUSD joins the Sepolia split; the platform wallet only writes the FleetGuard registry and ENS
const sepoliaChain = liveSepoliaChain(env);
const ethPort = liveSepoliaSenders(env).eth;
// Only for a user without a Sepolia root, who has no Sepolia desk (the first ETH desk start makes the root first)
const sepoliaVenue = makeVenue('sepolia', sepoliaIO(env));
// One smart-money and one whale reader for every user (their caches are shared). SMART_CANDIDATES points to a shipped
// snapshot of winning accounts (config/smart-candidates.json) so the ~38 MB leaderboard is never downloaded: the demo
// profile for small hosts (512 MB).
const candidatesFile = env.SMART_CANDIDATES;
const smart = makeSmartMoney(fetch, Date.now, candidatesFile ? { candidates: JSON.parse(readFileSync(candidatesFile, 'utf8')) as SmartAccount[] } : {});
const whales = makeWhales();
if (candidatesFile) console.log(`[platform] smart money from ${candidatesFile} (no leaderboard download)`);
// LLM calls per epoch per user tree (default 150; lower it on small hosts)
const computePool = Number(env.COMPUTE_POOL ?? 150);
const keeper = new Keeper(liveKeeperChains(env));

const rootOf = (u: User): UserRoot => ({ name: u.rootName, accountId: u.rootAccountId!, key: fileStore(userDir(dataDir, u.username)).keys.get(u.rootName) });
/** The user's Sepolia venue: their own Sepolia root signs its money moves (one venue per root, kept). */
const userSepoliaVenues = new Map<string, VenuePort>();
const sepoliaVenueOf = (u: User): VenuePort => {
  const sep = userSepoliaRoot(dataDir, u);
  if (!sep) return sepoliaVenue;
  let v = userSepoliaVenues.get(sep.address);
  if (!v) userSepoliaVenues.set(sep.address, (v = makeVenue('sepolia', sepoliaIO(env, { key: `0x${sep.key.toStringRaw()}` }))));
  return v;
};
const venuesOf = (u: User): Record<'hedera' | 'sepolia', VenuePort> => ({ hedera: makeVenue('hedera', hederaIO(env, rootOf(u))), sepolia: sepoliaVenueOf(u) });

// ---- one engine per ready user ----
interface Engine {
  /** Stop the timers and the runner (no new work). */
  halt(): void;
  /** Resolves when no epoch or seal is running. */
  idle(): Promise<void>;
  /** Release the context (Hedera client and the data-dir lock). */
  close(): void;
  /** Log to the user's tree (HCS and the journal), through the engine that owns the data directory. */
  log(entry: LogEntry): Promise<void>;
  /** The engine's context: desk starts, pauses and resumes write the tree through it (one writer per data directory). */
  ctx: EngineCtx;
  /** A desk the owner started while the engine runs: tick it from now on (and use the user's Sepolia root). */
  addDesk(team: string): void;
}
const engines = new Map<string, Engine>();
const starting = new Set<string>();
let stopping = false;

async function startEngine(u: User): Promise<void> {
  if (stopping || u.status !== 'ready' || !u.rootAccountId || engines.has(u.username) || starting.has(u.username)) return;
  starting.add(u.username);
  let ctx: Awaited<ReturnType<typeof buildLiveCtx>> | null = null;
  let runner: Runner | null = null;
  try {
    const udir = userDir(dataDir, u.username);
    const root = rootOf(u);
    // the platform owns shutdown: the lock installs no signal handlers, stop() below releases it
    // the tree's ENS queue: agent names queued by signup and desk starts, written in the background by this engine
    ctx = await buildLiveCtx(env, udir, root, { handleSignals: false }, { ensQueue: true });
    const c = ctx;
    // mutable: a first ETH desk start gives the user a Sepolia root, and the runner and epochs use it from then on
    const venues = venuesOf(u);
    const ensQueue = c.ensQueue!;
    runner = new Runner(c, llm, defaultRegistry(), venues, ensQueue);
    runner.ensDrain = ensDrain;
    runner.smart = smart;
    runner.whales = whales;
    const notary = new Notary(c, c.journal);
    const tree = () => c.store.load()!;
    // paused desks get their timers too: the runner skips them until the owner resumes them
    const desks = Object.values(tree().nodes).filter((n) => n.role === 'desk' && (n.status === 'active' || n.status === 'paused')).map((n) => n.team!);
    // the perp registry cap is otherwise only refreshed by an epoch (as run-live does)
    for (const t of Object.values(tree().nodes)) {
      if (t.role !== 'trader' || t.instrument !== 'perps' || t.status !== 'active') continue;
      await venues[t.venue ?? 'hedera'].registerAgent(t.evmAddress, { maxPerSwapUsd: t.capUsd ?? t.limit ?? 100, maxPerDayUsd: (t.capUsd ?? t.limit ?? 100) * 2, maxLeverage: MAX_LEVERAGE })
        .catch((e) => console.error(`[${u.username}] caps`, t.name, String(e).slice(0, 120)));
    }
    runner.cooldownSec = COOLDOWN_SEC;
    runner.start(desks);
    runner.startTaskSweep(60);
    // names queued by signup (or a desk start before a restart) start at once, not at the first sweep
    const queued = ensQueue.pending();
    if (queued.names || queued.records) console.log(`[${u.username}] ENS: ${queued.names} names and ${queued.records} record writes queued`);
    void runner.kickEns();

    let busy: Promise<void> | null = null;
    const unsealed = new Set<number>();
    const epochTimer = setInterval(() => {
      if (busy) return void console.log(`[${u.username}] EPOCH-SKIP previous epoch still running`);
      busy = (async () => {
        const ended = tree().epoch;
        // Deposit model: the root's free tUSD joins the split; its traders' fee HBAR comes from the root (signed by the
        // root key), never from the operator, and the root itself is funded by the user's HBAR deposits
        const finding = (data: Record<string, unknown>) => c.log({ agent: root.name, kind: 'finding', ts: Math.floor(Date.now() / 1000), data });
        // the Sepolia root may have been made since the engine started (first ETH desk start)
        const sep = userSepoliaRoot(dataDir, getUser(dataDir, u.username) ?? u);
        const s = await runEpochV2(c, {
          venues, ensQueue, feedback, computePool, writeEns: true, evolve,
          fuel: userFuel(hbarPort, root, finding),
          feeHbar: USER_FEE_TARGET,
          // money per network: each root's free tUSD joins its own network's split, never the other's
          rootFreeUsd: {
            hedera: rootFreeUsd(fundsChain, root.accountId, () => hederaTraders(tree())),
            ...(sep ? { sepolia: sepoliaRootFreeUsd(sepoliaChain, sep.address, () => sepoliaTraders(tree())) } : {}),
          },
          ...(sep ? { sepoliaFuel: sepoliaFuel(ethPort, sep, finding) } : {}),
        });
        // a seal that fails (network) is retried after every later epoch until it lands; it is idempotent
        unsealed.add(ended);
        const seals: string[] = [];
        for (const e of [...unsealed].sort((a, b) => a - b)) {
          try {
            const seal = await notary.seal(e);
            unsealed.delete(e);
            seals.push(`${e}:${seal.root.slice(0, 14)}(${seal.leaves})`);
          } catch (err) {
            console.error(`[${u.username}] seal of epoch ${e} failed, will retry:`, String(err).slice(0, 120));
          }
        }
        console.log(`[${u.username}] EPOCH ${JSON.stringify({ epoch: s.epoch, rho: s.rho, flows: s.flows, cut: s.cut, reborn: s.reborn, sealed: seals, unsealed: [...unsealed] })}`);
      })().catch((e) => console.error(`[${u.username}] epoch failed:`, String(e).slice(0, 160))).finally(() => { busy = null; });
    }, epochMin * 60_000);

    const r = runner;
    engines.set(u.username, {
      halt: () => { clearInterval(epochTimer); r.stop(); },
      idle: async () => { while (busy) await busy; },
      close: () => c.close(),
      log: (entry) => c.log(entry),
      ctx: c,
      addDesk: (team) => {
        venues.sepolia = sepoliaVenueOf(getUser(dataDir, u.username) ?? u);
        r.addTeam(team);
        void r.kickEns(); // the desk's names were queued by its start
        console.log(`[platform] ${u.username}: desk ${team} added to the running engine`);
      },
    });
    console.log(`[platform] engine started for ${u.username} (${u.rootName}, root ${u.rootAccountId}, desks ${desks.join(', ')})`);
  } catch (e) {
    console.error(`[platform] could not start ${u.username}'s engine, will retry:`, String(e).slice(0, 160));
    // nothing half-started is kept: the next rescan builds a fresh context
    try { runner?.stop(); } catch { /* not started */ }
    try { ctx?.close(); } catch { /* already closed */ }
  } finally {
    starting.delete(u.username);
  }
}

/** Run `fn` with the user's engine context, starting the engine first when it is not running (one writer per directory). */
async function withEngineCtx<T>(u: User, fn: (ctx: EngineCtx) => Promise<T>): Promise<T> {
  const cur = getUser(dataDir, u.username) ?? u;
  await startEngine(cur);
  for (let i = 0; i < 120 && starting.has(u.username); i++) await new Promise((r) => setTimeout(r, 500));
  const e = engines.get(u.username);
  if (!e) throw new Error(`the engine of ${u.username} is not running`);
  return fn(e.ctx);
}

const rescan = async () => {
  for (const u of Object.values(loadRegistry(dataDir).users)) if (u.status === 'ready') await startEngine(u);
};

// ---- API: legacy read-only routes + platform routes; signup jobs run in this process ----
const signupDeps = await liveSignupDeps(env, dataDir, { onReady: (u) => void startEngine(u), log: (l) => console.log(l) });
console.log(`[platform] signup limits: ${JSON.stringify(signupDeps.limits)}`);
const signups = signupService(signupDeps); // one signup job at a time; others get 429
// TRUST_PROXY=1 only behind a reverse proxy: the per-IP limits then use X-Forwarded-For
const app = createApi({ dataDir, rootAccountId: env.HEDERA_OPERATOR_ID!, apiUrl, sepoliaRpc: env.SEPOLIA_RPC_URL, trustProxy: /^(1|true|yes)$/i.test(env.TRUST_PROXY ?? '') });
const origins = originsFromEnv(env.PLATFORM_ORIGINS);
// deposits and withdrawals on both networks; a withdrawal is logged to the user's tree through its engine (one writer
// per data directory), or straight to its journal while the engine is not running
const funds = liveFunds(env, dataDir, {
  log: (l) => console.log(l),
  record: async (u, e) => {
    const entry: LogEntry = { agent: u.rootName, kind: e.kind, data: e.data, txId: e.txId, ts: Math.floor(Date.now() / 1000) };
    const engine = engines.get(u.username);
    if (engine) return engine.log(entry);
    const tree = fileStore(userDir(dataDir, u.username)).load();
    new Journal(`${userDir(dataDir, u.username)}/journal`).append(tree?.epoch ?? 0, { ...entry, data: e.data });
  },
});
// the owner's desks: started as background jobs (one at a time), paused and resumed through the user's engine
const desks = desksService({
  dir: dataDir,
  specs: {
    'hbar-desk': loadDeskTemplate('hbar-desk'),
    'eth-desk': loadDeskTemplate('eth-desk'),
  },
  tokens: { hedera: loadHederaConfig().tUSD, sepolia: loadFleetConfig().tUSD },
  withCtx: withEngineCtx,
  venueFor: (u, n) => (n === 'hedera' ? makeVenue('hedera', hederaIO(env, rootOf(u))) : sepoliaVenueOf(u)),
  balances: (u, n) => funds.networkBalances(u, n),
  onStarted: (u, t: DeskTemplate) => engines.get(u.username)?.addDesk(t),
  log: (l) => console.log(l),
});
console.log(`[platform] sign-in offered to: ${origins.join(', ')}`);
registerPlatform(app, {
  dir: dataDir,
  auth: new Auth({ secret: env.PLATFORM_SECRET, origins }),
  signup: async (owner, username) => {
    if (stopping) return { code: 503, body: { error: 'the platform is restarting; try again in a few minutes' } };
    const r = await signups.signup({ owner, username });
    return { code: r.code, body: r.body };
  },
  // read per use: a user's Sepolia root may be made after the tree's reader (first ETH desk start)
  venuesFor: (u) => {
    const hedera = makeVenue('hedera', hederaIO(env, rootOf(u)));
    return { hedera, get sepolia() { return sepoliaVenueOf(getUser(dataDir, u.username) ?? u); } };
  },
  sepoliaRpc: env.SEPOLIA_RPC_URL,
  // ENS search: read-only records of the searched names (cached 60 s per name), no key
  platformName: env.ENS_PARENT_NAME,
  ensReader: createEnsReader({ rpcUrl: env.SEPOLIA_RPC_URL! }),
  funds,
  desks,
});
// Storage health: queued writes and writes that failed for good (each is also logged when it happens)
app.get('/health/storage', async () => (db ? { mode: 'database', ...(({ pending, failed }) => ({ pending, failed }))(db.status()) } : { mode: 'files' }));
await app.listen({ port, host });
console.log(`Hatchery platform on http://${host}:${port}: epoch every ${epochMin} min, keeper every ${keeperMin} min`);

// ---- loops ----
void keeper.round().catch((e) => console.error('[keeper]', String(e).slice(0, 160)));
const timers = [
  setInterval(() => void keeper.round().catch((e) => console.error('[keeper]', String(e).slice(0, 160))), keeperMin * 60_000),
  setInterval(() => void rescan().catch((e) => console.error('[platform] rescan', String(e).slice(0, 160))), RESCAN_SEC * 1000),
];
await rescan();

/**
 * Graceful stop: no new work (timers, runners, API), then wait for running epochs, seals and the signup job (up to
 * STOP_WAIT_MS), then release every user's context and lock, then (database mode) wait for every queued write to reach
 * the database (up to FLUSH_WAIT_MS) and release the database locks, then exit. A second signal exits at once.
 */
const stop = async (code: number) => {
  if (stopping) {
    console.log('[platform] second signal: exiting now');
    process.exit(code);
  }
  stopping = true;
  console.log('[platform] stopping: waiting for running epochs, seals, signups and desk starts…');
  timers.forEach(clearInterval);
  for (const e of engines.values()) e.halt();
  const closing = app.close().catch(() => undefined);
  const work = Promise.all([...[...engines.values()].map((e) => e.idle()), signups.idle(), desks.idle()]).then(() => true);
  const finished = await Promise.race([work, new Promise<false>((r) => setTimeout(() => r(false), STOP_WAIT_MS))]);
  if (!finished) console.log(`[platform] still busy after ${STOP_WAIT_MS / 1000}s; stopping anyway`);
  for (const e of engines.values()) {
    try { e.close(); } catch { /* already closed */ }
  }
  await closing;
  if (db) {
    const r = await db.flush(FLUSH_WAIT_MS);
    if (r.pending || r.failed) console.error(`[platform] database: ${r.pending} writes still pending, ${r.failed} failed (see the [db] lines above)`);
    else console.log('[platform] database: every write is stored');
    await db.close();
  }
  process.exit(code);
};
process.on('SIGINT', () => void stop(130));
process.on('SIGTERM', () => void stop(143));
