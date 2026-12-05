import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { Notary } from '../src/agents/notary';
import { runEpochV2 } from '../src/agents/epochV2';
import { Runner } from '../src/agents/runner';
import { registerPlatform } from '../src/api/platform';
import { createApi } from '../src/api/server';
import { defaultRegistry } from '../src/blocks/registry';
import { readEnv } from '../src/env';
import { hederaIO, makeVenue, sepoliaIO, type VenuePort } from '../src/evm/venues';
import { topUpHbar } from '../src/hedera/accounts';
import { createOperator } from '../src/hedera/client';
import { createRater, ensureRaterKey, fundRater } from '../src/identity/reputation';
import { createLlm } from '../src/llm/client';
import { Keeper } from '../src/market/keeper';
import { liveKeeperChains } from '../src/market/live';
import { Auth } from '../src/platform/auth';
import { liveSignupDeps, ROOT_HBAR } from '../src/platform/live';
import { loadRegistry, userDir, type User } from '../src/platform/registry';
import { recoverInterrupted, signup } from '../src/platform/signup';
import { MAX_LEVERAGE } from '../src/traders/common';
import { buildLiveCtx, type UserRoot } from '../src/tree/ctx';
import { EnsQueue } from '../src/tree/ensQueue';
import { fileStore } from '../src/tree/store';

/**
 * v3 platform: one process for the API (legacy read-only routes + the platform routes), the price keeper, signup jobs
 * and every ready user's engine (runner, epochs, seals). Each user's data directory has exactly one writer: signup
 * writes it until the user is `ready`, then only that user's engine does.
 * usage: tsx scripts/platform.ts [--epoch-min 30] [--keeper-min 3]
 */
const arg = (name: string, def: number) => (process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : def);
const epochMin = arg('--epoch-min', 30);
const keeperMin = arg('--keeper-min', 3);
const COOLDOWN_SEC = 600;
const RESCAN_SEC = 30;
const evolve = { probationSec: 60 * 60, idleSec: 120 * 60 };

const env = readEnv();
if (!env.PLATFORM_SECRET || env.PLATFORM_SECRET.length < 16) throw new Error('PLATFORM_SECRET is required, 16 characters or more (it signs the session tokens)');
const port = Number(env.PORT ?? (new URL(env.API_URL ?? 'http://localhost:8787').port || 8787));
const host = env.HOST ?? '127.0.0.1';
const dataDir = env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname;
const apiUrl = env.API_URL ?? `http://localhost:${port}`;
process.setMaxListeners(0); // every user context adds its lock's exit handlers

const interrupted = recoverInterrupted(dataDir);
if (interrupted.length) console.log(`[platform] signups interrupted by the last stop, marked failed (owners can retry): ${interrupted.join(', ')}`);

// ---- shared by every user ----
const llm = createLlm(
  { baseUrl: env.LLM_BASE_URL!, apiKey: env.LLM_API_KEY!, model: env.LLM_MODEL! },
  env.LLM_FALLBACK_API_KEY ? { baseUrl: env.LLM_FALLBACK_BASE_URL!, apiKey: env.LLM_FALLBACK_API_KEY, model: env.LLM_FALLBACK_MODEL! } : undefined,
  fetch,
  { minGapMs: 1500, maxConcurrent: 3 }, // every user's desks share the free-tier model quota
);
const rater = ensureRaterKey(`${dataDir}/rater.key`);
await fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address });
const feedback = createRater({ rpcUrl: env.SEPOLIA_RPC_URL!, raterKey: rater.key, apiUrl });
const feeClient = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!).client; // tops up trader fee HBAR
const sepoliaVenue = makeVenue('sepolia', sepoliaIO(env));
const keeper = new Keeper(liveKeeperChains(env));

const rootOf = (u: User): UserRoot => ({ name: u.rootName, accountId: u.rootAccountId!, key: fileStore(userDir(dataDir, u.username)).keys.get(u.rootName) });
const venuesOf = (root: UserRoot): Record<'hedera' | 'sepolia', VenuePort> => ({ hedera: makeVenue('hedera', hederaIO(env, root)), sepolia: sepoliaVenue });

// ---- one engine per ready user ----
interface Engine { stop(): void }
const engines = new Map<string, Engine>();
const starting = new Set<string>();

async function startEngine(u: User): Promise<void> {
  if (u.status !== 'ready' || !u.rootAccountId || engines.has(u.username) || starting.has(u.username)) return;
  starting.add(u.username);
  try {
    const udir = userDir(dataDir, u.username);
    const root = rootOf(u);
    const ctx = await buildLiveCtx(env, udir, root);
    const venues = venuesOf(root);
    const ensQueue = new EnsQueue(`${udir}/ens-queue.json`);
    const runner = new Runner(ctx, llm, defaultRegistry(), venues, ensQueue);
    const notary = new Notary(ctx, ctx.journal);
    const tree = () => ctx.store.load()!;
    const desks = Object.values(tree().nodes).filter((n) => n.role === 'desk' && n.status === 'active').map((n) => n.team!);
    // the perp registry cap is otherwise only refreshed by an epoch (as run-live does)
    for (const t of Object.values(tree().nodes)) {
      if (t.role !== 'trader' || t.instrument !== 'perps' || t.status !== 'active') continue;
      await venues[t.venue ?? 'hedera'].registerAgent(t.evmAddress, { maxPerSwapUsd: t.capUsd ?? t.limit ?? 100, maxPerDayUsd: (t.capUsd ?? t.limit ?? 100) * 2, maxLeverage: MAX_LEVERAGE })
        .catch((e) => console.error(`[${u.username}] caps`, t.name, String(e).slice(0, 120)));
    }
    runner.cooldownSec = COOLDOWN_SEC;
    runner.start(desks);
    runner.startTaskSweep(60);

    let busy = false;
    const unsealed = new Set<number>();
    const epochTimer = setInterval(() => {
      if (busy) return void console.log(`[${u.username}] EPOCH-SKIP previous epoch still running`);
      busy = true;
      void (async () => {
        const ended = tree().epoch;
        // the user's root pays its own approval fees from its HBAR; keep it able to
        await topUpHbar(feeClient, u.rootAccountId!, 10, ROOT_HBAR).catch((e) => console.error(`[${u.username}] root top-up`, String(e).slice(0, 120)));
        const s = await runEpochV2(ctx, { venues, ensQueue, feedback, computePool: 150, writeEns: true, evolve, fuel: (acct) => topUpHbar(feeClient, acct, 8, 15) });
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
      })().catch((e) => console.error(`[${u.username}] epoch failed:`, String(e).slice(0, 160))).finally(() => { busy = false; });
    }, epochMin * 60_000);

    engines.set(u.username, { stop: () => { clearInterval(epochTimer); runner.stop(); ctx.close(); } });
    console.log(`[platform] engine started for ${u.username} (${u.rootName}, root ${u.rootAccountId}, desks ${desks.join(', ')})`);
  } catch (e) {
    console.error(`[platform] could not start ${u.username}'s engine, will retry:`, String(e).slice(0, 160));
  } finally {
    starting.delete(u.username);
  }
}

const rescan = async () => {
  for (const u of Object.values(loadRegistry(dataDir).users)) if (u.status === 'ready') await startEngine(u);
};

// ---- API: legacy read-only routes + platform routes; signup jobs run in this process ----
const signupDeps = await liveSignupDeps(env, dataDir, { onReady: (u) => void startEngine(u), log: (l) => console.log(l) });
const app = createApi({ dataDir, rootAccountId: env.HEDERA_OPERATOR_ID!, apiUrl, sepoliaRpc: env.SEPOLIA_RPC_URL });
registerPlatform(app, {
  dir: dataDir,
  auth: new Auth({ secret: env.PLATFORM_SECRET }),
  signup: async (owner, username) => {
    const r = await signup(signupDeps, { owner, username });
    return { code: r.code, body: r.body };
  },
  venuesFor: (u) => venuesOf(rootOf(u)),
  sepoliaRpc: env.SEPOLIA_RPC_URL,
});
await app.listen({ port, host });
console.log(`Hatchery platform on http://${host}:${port}: epoch every ${epochMin} min, keeper every ${keeperMin} min`);

// ---- loops ----
void keeper.round().catch((e) => console.error('[keeper]', String(e).slice(0, 160)));
const timers = [
  setInterval(() => void keeper.round().catch((e) => console.error('[keeper]', String(e).slice(0, 160))), keeperMin * 60_000),
  setInterval(() => void rescan().catch((e) => console.error('[platform] rescan', String(e).slice(0, 160))), RESCAN_SEC * 1000),
];
await rescan();

const stop = async () => {
  timers.forEach(clearInterval);
  for (const e of engines.values()) e.stop();
  await app.close();
  process.exit(0);
};
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
