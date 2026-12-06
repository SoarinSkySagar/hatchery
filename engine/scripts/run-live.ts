import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { appendFileSync, mkdirSync } from 'node:fs';
import { Notary } from '../src/agents/notary';
import { runEpochV2 } from '../src/agents/epochV2';
import { Runner } from '../src/agents/runner';
import { defaultRegistry } from '../src/blocks/registry';
import { readEnv } from '../src/env';
import { hederaIO, makeVenue, sepoliaIO } from '../src/evm/venues';
import { createRater, ensureRaterKey, fundRater, keepFunded } from '../src/identity/reputation';
import { topUpHbar } from '../src/hedera/accounts';
import { createOperator } from '../src/hedera/client';
import { MAX_LEVERAGE } from '../src/traders/common';
import { createLlm } from '../src/llm/client';
import { Keeper, keeperMinutes } from '../src/market/keeper';
import { liveKeeperChains } from '../src/market/live';
import { buildLiveCtx } from '../src/tree/ctx';
import { EnsQueue } from '../src/tree/ensQueue';

/**
 * The earning test: run every agent for a while on the testnets and measure honestly whether the desks make money.
 * usage: tsx scripts/run-live.ts [--hours 3] [--epoch-min 30] [--report-min 10] [--cooldown-sec 600] [--slow-writes-every 1] [--probation-min 60] [--idle-min 120] [--label name]
 * Prints REPORT lines and appends them to data/experiments/<label>.jsonl.
 */
const arg = (name: string, def: number) => (process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : def);
const label = process.argv.includes('--label') ? process.argv[process.argv.indexOf('--label') + 1]! : `run-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
const hours = arg('--hours', 3);
const epochMin = arg('--epoch-min', 30);
const cooldownSec = arg('--cooldown-sec', 600);
// ENS records and ERC-8004 ratings are slow Sepolia writes (one in flight at a time); write them every Nth epoch only
const slowEvery = arg('--slow-writes-every', 1);
let epochCount = 0;
const reportMin = arg('--report-min', 10);
// capped below the price staleness limit: a 15-minute keeper left every price stale at the moment it was due
const keeperAsked = arg('--keeper-min', 3);
const { minutes: keeperMin, capped: keeperCapped } = keeperMinutes(keeperAsked);
if (keeperCapped) console.error(`[keeper] --keeper-min ${keeperAsked} would let prices go stale between rounds; using ${keeperMin}`);
// tree evolution: no cut before this trial (and 3 epochs); a trader with nothing held and no trade this long is cut
const evolve = { probationSec: arg('--probation-min', 60) * 60, idleSec: arg('--idle-min', 120) * 60 };

const env = readEnv();
const dataDir = new URL('../../data', import.meta.url).pathname;
const ctx = await buildLiveCtx(env, dataDir);
const llm = createLlm(
  { baseUrl: env.LLM_BASE_URL!, apiKey: env.LLM_API_KEY!, model: env.LLM_MODEL! },
  env.LLM_FALLBACK_API_KEY ? { baseUrl: env.LLM_FALLBACK_BASE_URL!, apiKey: env.LLM_FALLBACK_API_KEY, model: env.LLM_FALLBACK_MODEL! } : undefined,
  fetch,
  { minGapMs: 1500, maxConcurrent: 3 }, // many desks share the free-tier model quota
);
const venues = { hedera: makeVenue('hedera', hederaIO(env)), sepolia: makeVenue('sepolia', sepoliaIO(env)) };
const ensQueue = new EnsQueue(`${dataDir}/ens-queue.json`);
const rater = ensureRaterKey(`${dataDir}/rater.key`);
await fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address });
// topped up before ratings while running (at most once a minute), not only at start
const feedback = keepFunded(
  createRater({ rpcUrl: env.SEPOLIA_RPC_URL!, raterKey: rater.key, apiUrl: env.API_URL ?? 'http://localhost:8787' }),
  () => fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address }),
);
const feeClient = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!).client; // pays top-ups for trader fee HBAR
const keeper = new Keeper(liveKeeperChains(env));
const runner = new Runner(ctx, llm, defaultRegistry(), venues, ensQueue);
const notary = new Notary(ctx, ctx.journal);

const tree = () => ctx.store.load()!;
const desks = Object.values(tree().nodes).filter((n) => n.role === 'desk' && n.status === 'active').map((n) => n.team!);
const tradersOf = (d: string) => Object.values(tree().nodes).filter((n) => n.team === d && n.role === 'trader');

// ---- baseline ----
await keeper.round();
const startPrices = { ...keeper.last! };
const t0 = Math.floor(Date.now() / 1000);
const valueOf = async (name: string) => {
  const n = tree().nodes[name]!;
  return (await venues[n.venue ?? 'hedera'].value(n.evmAddress)).usd;
};
const base: Record<string, number> = {};
/** Money epochs moved into (+) or out of (-) each trader, kept out of P&L. */
const funded: Record<string, number> = {};
for (const d of desks) for (const t of tradersOf(d)) base[t.name] = await valueOf(t.name);
console.log(`[${label}] start: desks ${desks.join(', ')}; prices ETH ${startPrices.ETH} HBAR ${startPrices.HBAR}; capital ${JSON.stringify(Object.fromEntries(desks.map((d) => [d, Math.round(tradersOf(d).reduce((s, t) => s + base[t.name]!, 0) * 100) / 100])))}`);

// ---- reporting ----
mkdirSync(`${dataDir}/experiments`, { recursive: true });
async function report(kind: 'REPORT' | 'FINAL') {
  const now = keeper.last ?? startPrices;
  const out: Record<string, unknown> = { label, kind, t: new Date().toISOString(), hoursRun: Math.round(((Date.now() / 1000 - t0) / 3600) * 100) / 100, epoch: tree().epoch, rho: tree().risk?.rho ?? 1, prices: { ETH: now.ETH, HBAR: now.HBAR } };
  const rows: Record<string, unknown> = {};
  for (const d of desks) {
    const spec = tree().desks![d] as { asset: 'ETH' | 'HBAR' };
    let start = 0;
    let cur = 0;
    const per: Record<string, unknown> = {};
    for (const t of tradersOf(d)) {
      const v = await valueOf(t.name).catch(() => NaN);
      start += base[t.name]! + (funded[t.name] ?? 0);
      cur += Number.isFinite(v) ? v : base[t.name]!;
      const j = ctx.journal.epochs().flatMap((e) => ctx.journal.epoch(e)).filter((e) => e.agent === t.name && e.ts >= t0);
      per[t.instrument!] = {
        value: Math.round(v * 100) / 100, status: tree().nodes[t.name]!.status, rep: Math.round((tree().nodes[t.name]!.rep ?? 1) * 1000) / 1000,
        actions: j.filter((e) => e.kind === 'action').length, refused: j.filter((e) => e.kind === 'refused').length, decisions: j.filter((e) => e.kind === 'decision').length,
      };
    }
    const move = now[spec.asset] / startPrices[spec.asset] - 1;
    rows[d] = {
      fundedUsd: Math.round(tradersOf(d).reduce((x, t) => x + (funded[t.name] ?? 0), 0) * 100) / 100,
      startUsd: Math.round(start * 100) / 100, nowUsd: Math.round(cur * 100) / 100,
      pnlUsd: Math.round((cur - start) * 100) / 100, pnlPct: Math.round(((cur - start) / start) * 10000) / 100,
      holdAssetPct: Math.round(move * 10000) / 100, holdCashPct: 0, traders: per,
    };
  }
  out.desks = rows;
  const line = JSON.stringify(out);
  appendFileSync(`${dataDir}/experiments/${label}.jsonl`, line + '\n');
  console.log(`${kind} ${line}`);
}

// ---- run ----
const only = desks;
runner.cooldownSec = cooldownSec;
// The perp registry cap is otherwise only refreshed by an epoch; set it now so traders do not ask for more than it allows.
for (const d of desks) for (const t of tradersOf(d)) {
  if (t.instrument !== 'perps' || t.status !== 'active') continue;
  await venues[t.venue ?? 'hedera'].registerAgent(t.evmAddress, { maxPerSwapUsd: t.capUsd ?? t.limit ?? 100, maxPerDayUsd: (t.capUsd ?? t.limit ?? 100) * 2, maxLeverage: MAX_LEVERAGE })
    .catch((e) => console.error('[caps]', t.name, String(e).slice(0, 120)));
}
runner.start(only);
runner.startTaskSweep(60);
let stopping = false;
let epochBusy = false;
// While an epoch moves money, balances change before `funded` learns about it: a report then shows the move as P&L
let epochDone: Promise<void> = Promise.resolve();
const unsealed = new Set<number>();
const every = (min: number, f: () => Promise<unknown>) => setInterval(() => { if (!stopping) void f().catch((e) => console.error('[loop]', String(e).slice(0, 160))); }, min * 60_000);

const timers = [
  every(keeperMin, () => keeper.round()),
  every(reportMin, async () => { if (epochBusy) return void console.log('REPORT-SKIP epoch is moving money'); await report('REPORT'); }),
  every(epochMin, async () => {
    if (epochBusy) { console.log('EPOCH-SKIP previous epoch still running'); return; }
    epochBusy = true;
    let finish!: () => void;
    epochDone = new Promise<void>((r) => { finish = r; });
    try {
    const ended = tree().epoch; // the epoch that just ended
    const s = await runEpochV2(ctx, { venues, ensQueue, feedback, computePool: 150, writeEns: true, evolve, fuel: (acct) => topUpHbar(feeClient, acct, 8, 15), skipSlowWrites: ++epochCount % slowEvery !== 0, onPhase: (n, ms) => { if (n !== 'start') console.log(`EPOCH-PHASE ${n} ${(ms / 1000).toFixed(1)}s`); }, onTrader: (n, ms, w) => console.log(`EPOCH-TRADER ${n.split('.').slice(0, 2).join('.')} ${(ms / 1000).toFixed(1)}s [${w.join(',')}]`) });
    for (const [n, f] of Object.entries(s.flows)) funded[n] = (funded[n] ?? 0) + f;
    // A seal that fails (network) is retried at every later epoch until it lands; it is idempotent.
    unsealed.add(ended);
    const seals: string[] = [];
    for (const e of [...unsealed].sort((a, b) => a - b)) {
      try {
        const seal = await notary.seal(e);
        unsealed.delete(e);
        seals.push(`${e}:${seal.root.slice(0, 14)}(${seal.leaves})`);
      } catch (err) {
        console.error(`[notary] seal of epoch ${e} failed, will retry:`, String(err).slice(0, 120));
      }
    }
    console.log(`EPOCH ${JSON.stringify({ epoch: s.epoch, rho: s.rho, money: s.money, flows: s.flows, stopped: s.stopped, closed: s.closed, cut: s.cut, reborn: s.reborn, survived: s.survived.length, deepest: s.deepest, feedback: Object.keys(s.feedback).length, sealed: seals, unsealed: [...unsealed] })}`);
    } finally {
      epochBusy = false;
      finish();
    }
  }),
];

const stop = async () => {
  if (stopping) return;
  stopping = true;
  timers.forEach(clearInterval);
  runner.stop();
  // let a running epoch finish (at most 15 min) so the final numbers are not caught halfway through a reallocation
  await Promise.race([epochDone, new Promise((r) => setTimeout(r, 15 * 60_000))]);
  await report('FINAL');
  ctx.close();
  process.exit(0);
};
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
setTimeout(() => void stop(), hours * 3600_000);
console.log(`[${label}] running for ${hours} h: epoch every ${epochMin} min, report every ${reportMin} min`);
