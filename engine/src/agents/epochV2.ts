import { EmbassyReport, Forecast } from '../messages/schema';
import { brier, forecastRep, traderRep } from '../policy/reputation';
import { splitByReputation } from '../policy/split';
import type { EngineCtx } from '../tree/ports';
import type { EnsQueue } from '../tree/ensQueue';
import type { FeedbackPort } from '../identity/reputation';
import { retireTaskNodes } from '../tree/taskNodes';
import { deepestDepth, ensureBirth, EVOLVE_DEFAULTS, flowCompute, isIdle, nextFocus, pastProbation, rebirthResearcher, type EvolveOpts } from '../tree/evolve';
import { rebirthTrader } from './rebirth';
import { GAS_RESERVE_HBAR, type VenueKind } from '../evm/venues';
import type { AgentNode } from '../tree/types';
import { now } from './common';
import { MAX_LEVERAGE } from '../traders/common';
import { Warden, type Venues } from './warden';

export interface EpochV2Deps {
  venues: Venues;
  /** LLM calls to hand out this epoch (default 120). */
  computePool?: number;
  /** Minimum share every trader and researcher keeps (USD for money, calls for compute use floor/5). */
  floorUsd?: number;
  /** Write reputation and limits to ENS (slow on Sepolia). */
  writeEns?: boolean;
  repFloor?: number;
  /** Set false when a v1 epoch already advanced the counter this round. */
  advanceEpoch?: boolean;
  /** Task nodes retired this epoch have their ENS names removed through this queue. */
  ensQueue?: EnsQueue;
  /** Called with a trader's Hedera account before the epoch touches it (tops up fee HBAR). Failures are logged, never fatal. */
  fuel?: (hederaAccountId: string) => Promise<unknown>;
  /** The same for a Sepolia trader, with its address (tops up gas ETH from the user's Sepolia root). */
  sepoliaFuel?: (address: `0x${string}`) => Promise<unknown>;
  /** Timing hook: called as each step ends with its name and duration in ms. */
  onPhase?: (name: string, ms: number) => void;
  /** Timing hook for the money step: each trader's duration and which chain writes it needed. */
  onTrader?: (name: string, ms: number, writes: string[]) => void;
  /** Skip the slow Sepolia writes (ENS records, ERC-8004 ratings) this epoch. */
  skipSlowWrites?: boolean;
  /** Posts each registered trader's epoch return to the ERC-8004 Reputation Registry. */
  feedback?: FeedbackPort;
  /** Tree evolution: probation and idle limits (defaults: 1 h and 3 epochs, 2 h idle). */
  evolve?: Partial<EvolveOpts>;
  /** HBAR a Hedera trader is topped up to for fees (default 15); it is not a position and a rebirth does not sell it. */
  feeHbar?: number;
  /**
   * A user tree (deposit model): per network, the root's free tUSD in USD there, its balance minus the allowances it
   * has outstanding to its traders on that network, never below 0. It joins that network's money split, so a deposit
   * reaches the traders through the allowance step (as a flow, not P&L); money never crosses chains. A bare function
   * is the Hedera root's. Without it the pool is only what the traders hold (legacy tree).
   */
  rootFreeUsd?: (() => Promise<number>) | Partial<Record<VenueKind, () => Promise<number>>>;
}

export type CutReason = 'low-rep' | 'low-score' | 'idle' | 'stopped';

export interface EpochV2Summary {
  epoch: number;
  rho: number;
  values: Record<string, number>;
  returns: Record<string, number>;
  reputations: Record<string, number>;
  money: Record<string, number>;
  /** USD the reallocation moved into (+) or out of (-) each trader; not trading P&L. */
  flows: Record<string, number>;
  compute: Record<string, number>;
  stopped: string[];
  tookProfit: string[];
  closed: string[];
  /** Trader name -> feedback transaction, or 'failed'. */
  feedback: Record<string, string>;
  /** Task nodes that forecast well and live on into the next epoch. */
  survived: string[];
  /** Depth of the deepest active node after the epoch. */
  deepest: number;
  /** Decision makers cut this epoch and why; every cut is reborn (listed in `reborn`, with revived ones). */
  cut: { name: string; reason: CutReason }[];
  reborn: string[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 1);

/**
 * One epoch of the v2 tree (spec 6): value traders -> stop-loss and take-profit -> score forecasts against the real
 * move -> update reputations -> split money and compute by reputation -> close weak research nodes -> recover risk.
 */
/** Registry caps are written at this multiple of the trader's share, and rewritten once the share falls below CAP_SHRINK of them. */
const CAP_HEADROOM = 1.25;
const CAP_SHRINK = 0.6;

export async function runEpochV2(ctx: EngineCtx, deps: EpochV2Deps): Promise<EpochV2Summary> {
  const pool = deps.computePool ?? 120;
  let t = Date.now();
  let last = 'start';
  const phase = (name: string) => { deps.onPhase?.(last, Date.now() - t); last = name; t = Date.now(); };
  const floor = deps.floorUsd ?? 20;
  const repFloor = deps.repFloor ?? 0.2;
  const { venues } = deps;
  let tree = ctx.store.load()!;
  const advance = deps.advanceEpoch !== false;
  const epoch = advance ? tree.epoch + 1 : tree.epoch;
  // A desk the owner paused is out of the money split, the evolution and the allowances; only the warden still guards
  // its traders (positions stay protected by their stop-loss)
  const desks = Object.values(tree.nodes).filter((n) => n.role === 'desk' && n.status === 'active');
  const pausedDesks = Object.values(tree.nodes).filter((n) => n.role === 'desk' && n.status === 'paused');
  const traders = (d: AgentNode) => Object.values(tree.nodes).filter((n) => n.parent === d.name && n.role === 'trader' && n.status === 'active');
  const pausedTraders = (d: AgentNode) => Object.values(tree.nodes).filter((n) => n.parent === d.name && n.role === 'trader' && n.status === 'paused');
  const evo: EvolveOpts = { ...EVOLVE_DEFAULTS, ...deps.evolve };
  const cut: EpochV2Summary['cut'] = [];
  const reborn: string[] = [];
  const deskSpec = (team: string) => tree.desks?.[team] as { asset: 'ETH' | 'HBAR'; intel: { queries: string[] }; trading?: { minConfidence?: number } };

  // 0. Evolution bookkeeping: nodes from before evolution start their trial now, and a desk whose researchers were
  // pruned under the old rules gets them back (reborn in place), so no desk stays silent.
  // Traders keep acting while the epoch runs (it takes minutes) and write these fields to the store; the epoch's own
  // copy is older, so take the store's newer values before every save instead of overwriting them.
  const save = () => {
    const fresh = ctx.store.load()!;
    for (const n of Object.values(tree.nodes)) {
      const f = fresh.nodes[n.name];
      // the owner paused or resumed a desk while the epoch ran: the owner's status wins over the epoch's older copy
      if (f && f.status !== n.status && (n.status === 'active' || n.status === 'paused') && (f.status === 'paused' || n.status === 'paused')) n.status = f.status;
      if (n.role !== 'trader' || !f) continue;
      n.lastActionAt = Math.max(n.lastActionAt ?? 0, f.lastActionAt ?? 0) || undefined;
      if (!reborn.includes(n.name)) {
        n.lastActiveAt = Math.max(n.lastActiveAt ?? 0, f.lastActiveAt ?? 0) || undefined;
        n.orders = f.orders;
      }
    }
    ctx.store.save(tree);
  };
  ensureBirth(tree, epoch, now());
  const teams = new Set(desks.map((d) => d.team));
  for (const n of Object.values(tree.nodes)) {
    if (n.role !== 'researcher' || n.durable === false || n.status !== 'pruned' || !teams.has(n.team)) continue;
    const focus = nextFocus(tree, n.team!, new Set(), n.focus, deskSpec(n.team!).intel.queries);
    for (const gone of rebirthResearcher(tree, n, focus, epoch, now())) deps.ensQueue?.enqueue({ op: 'remove', name: gone });
    reborn.push(n.name);
    await ctx.log({ agent: n.name, kind: 'reborn', ts: now(), data: { generation: n.generation, focus, reason: 'revived' } });
  }
  save();

  phase('1 values');
  // 1. Value every active trader
  const values: Record<string, number> = {};
  const parts: Record<string, Record<string, number>> = {};
  for (const d of desks) for (const t of traders(d)) {
    const v = await venues[t.venue ?? 'hedera'].value(t.evmAddress);
    values[t.name] = v.usd;
    parts[t.name] = v.parts;
  }
  // a paused desk's traders are valued for the warden only
  const guarded: Record<string, number> = { ...values };
  for (const d of pausedDesks) for (const t of pausedTraders(d)) {
    try {
      guarded[t.name] = (await venues[t.venue ?? 'hedera'].value(t.evmAddress)).usd;
    } catch (e) {
      await ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { check: 'paused-trader-value', trader: t.name, error: String(e).slice(0, 160) } });
    }
  }

  phase('2 warden');
  // 2. Stop-loss and take-profit
  const warden = new Warden(ctx, venues);
  const { stopped, tookProfit } = await warden.check(guarded);
  tree = ctx.store.load()!;

  phase('3 trader rep');
  // 3. Trader reputation from this epoch's return
  const returns: Record<string, number> = {};
  for (const d of desks) for (const t of traders(d)) {
    const prev = t.lastValue ?? t.risk?.V0 ?? values[t.name]!;
    const r = prev > 0 ? (values[t.name]! - prev) / prev : 0;
    returns[t.name] = r;
    const node = tree.nodes[t.name]!;
    node.rep = traderRep(t.rep ?? 1, r);
    // the cut score reacts 15x harder than the money split: a steady 5 % loss reaches the floor, a flat trader stays near 1
    node.score = traderRep(node.score ?? 1, r, 30);
    node.lowRepEpochs = node.score < repFloor ? (node.lowRepEpochs ?? 0) + 1 : 0;
    node.lastValue = values[t.name];
  }

  phase('4 forecasts');
  // 4. Forecasts scored against the real price move since the last epoch
  const prices: Partial<Record<'ETH' | 'HBAR', number>> = {};
  const reportedNow = new Set<string>();
  for (const d of desks) {
    const spec = tree.desks![d.team!] as { asset: 'ETH' | 'HBAR' };
    const venue = venues[d.venue ?? 'hedera'];
    const now_ = (await venue.price(spec.asset)).price;
    prices[spec.asset] = now_;
    const before = tree.lastPrices?.[spec.asset];
    const intel = Object.values(tree.nodes).find((n) => n.parent === d.name && n.role === 'intel');
    if (before && intel?.topics.reports) {
      const up = now_ > before;
      const latest = new Map<string, Forecast>();
      // Only forecasts made in the epoch that is closing: the topic is read from the start, and a node that went
      // quiet (or a branch that survived) must not be scored again on an old call.
      for (const m of await ctx.hedera.readMessages(intel.topics.reports, 0)) {
        const f = Forecast.safeParse(m.json);
        // researchers stamp the counter as it was during the epoch: one below the epoch being closed (also when a v1
        // epoch already advanced the counter and this one runs with advanceEpoch off)
        if (f.success && f.data.by !== intel.name && f.data.epoch === epoch - 1) latest.set(f.data.by, f.data);
      }
      for (const [by, f] of latest) {
        const n = tree.nodes[by];
        if (n) n.rep = forecastRep(n.rep ?? 1, brier(f.direction, f.confidence, up));
        reportedNow.add(by);
      }
    }
  }

  phase('outside peers');
  // Outside peers whose paid signals were for this epoch are graded the same way
  const embTopic = tree.nodes[`embassy.${tree.root}`]?.topics.reports;
  if (embTopic && tree.peers) {
    for (const m of await ctx.hedera.readMessages(embTopic, 0)) {
      const r = EmbassyReport.safeParse(m.json);
      if (!r.success || r.data.kind !== 'outside-forecast') continue;
      const f = r.data.forecast;
      const before = tree.lastPrices?.[f.asset];
      const peer = tree.peers[r.data.peer];
      if (!peer || f.epoch !== tree.epoch || !before || prices[f.asset] === undefined) continue;
      peer.rep = forecastRep(peer.rep, brier(f.direction, f.confidence, prices[f.asset]! > before));
    }
  }

  phase('5 close nodes');
  // 5. Close research nodes that stay below the reputation floor; retire this epoch's task nodes
  const closed: string[] = [];
  for (const n of Object.values(tree.nodes)) {
    if (n.role !== 'researcher' || n.durable === false || n.status !== 'active') continue;
    n.lowRepEpochs = (n.rep ?? 1) < repFloor ? (n.lowRepEpochs ?? 0) + 1 : 0;
    // Cut only after a fair trial; a cut researcher is reborn in place with a new focus (the desk never loses it)
    if (n.lowRepEpochs >= 2 && pastProbation(n, epoch, now(), evo)) {
      await ctx.log({ agent: n.name, kind: 'cut', ts: now(), data: { reason: 'low-rep', rep: n.rep, epochsAlive: epoch - (n.bornEpoch ?? epoch), generation: n.generation } });
      const focus = nextFocus(tree, n.team!, reportedNow, n.focus, deskSpec(n.team!).intel.queries);
      for (const gone of rebirthResearcher(tree, n, focus, epoch, now())) deps.ensQueue?.enqueue({ op: 'remove', name: gone });
      await ctx.log({ agent: n.name, kind: 'reborn', ts: now(), data: { generation: n.generation, focus } });
      closed.push(n.name);
      cut.push({ name: n.name, reason: 'low-rep' });
      reborn.push(n.name);
    }
  }
  // Task nodes that reported this epoch and beat a coin flip live on (and may split again); the rest are retired
  const survived = Object.values(tree.nodes)
    .filter((n) => n.durable === false && n.role === 'researcher' && n.status === 'active' && reportedNow.has(n.name) && (n.rep ?? 1) >= 1)
    .map((n) => n.name);
  const keep = new Set(survived);
  for (const d of desks) for (const gone of retireTaskNodes(tree, d.name, keep)) deps.ensQueue?.enqueue({ op: 'remove', name: gone });
  const kept = survived.filter((n) => tree.nodes[n]!.status === 'active');
  for (const n of kept) await ctx.log({ agent: n, kind: 'survived', ts: now(), data: { rep: tree.nodes[n]!.rep, depth: tree.nodes[n]!.depth } });

  phase('5b evolve traders');
  // 5b. Cut traders that are stopped, scoring below the floor for 2 epochs, or idle, and rebirth each in place as a
  // mutated variant. One at a time: a stopped trader's re-registration is a root write that must stay in nonce order.
  for (const d of desks) {
    const minConf = deskSpec(d.team!).trading?.minConfidence ?? 0.55;
    const asset = deskSpec(d.team!).asset;
    const slot = Object.values(tree.nodes).filter((n) => n.parent === d.name && n.role === 'trader' && n.instrument && (n.status === 'active' || n.status === 'stopped'));
    for (const n of slot) {
      const feeUsd = (n.venue ?? 'hedera') === 'hedera' ? Math.max(0, (deps.feeHbar ?? 15) - GAS_RESERVE_HBAR) * (prices.HBAR ?? 0) : 0;
      const idle = async () => {
        const open = n.instrument === 'perps' ? !!(await venues[n.venue ?? 'hedera'].position(n.evmAddress, asset).catch(() => true)) : false;
        return isIdle(n, parts[n.name] ?? {}, now(), evo.idleSec, feeUsd, open);
      };
      const reason: CutReason | null = n.status === 'stopped' ? 'stopped'
        : !pastProbation(n, epoch, now(), evo) ? null
          : (n.lowRepEpochs ?? 0) >= 2 ? 'low-score'
            : (await idle()) ? 'idle' : null;
      if (!reason) continue;
      const was = { rep: n.rep, score: n.score, epochsAlive: epoch - (n.bornEpoch ?? epoch), generation: n.generation };
      try {
        const r = await rebirthTrader(ctx, venues, tree, n.name, { epoch, nowSec: now(), stopped: reason === 'stopped', deskMinConf: minConf, feeUsd });
        values[n.name] = r.capital;
        cut.push({ name: n.name, reason });
        reborn.push(n.name);
        await ctx.log({ agent: n.name, kind: 'cut', ts: now(), data: { reason, ...was } });
        await ctx.log({ agent: n.name, kind: 'reborn', ts: now(), data: { generation: r.generation, genome: r.genome, parent: r.parent, capital: r.capital, rep: n.rep } });
      } catch (e) {
        // the trader stays as it is and is tried again next epoch
        await ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { check: 'rebirth-failed', trader: n.name, reason, error: String(e).slice(0, 160) } });
      }
    }
  }
  save();

  phase('6 manager rep');
  // 6. Manager reputation: the mean of what they manage
  for (const d of desks) {
    const intel = Object.values(tree.nodes).find((n) => n.parent === d.name && n.role === 'intel')!;
    intel.rep = mean(Object.values(tree.nodes).filter((n) => n.parent === intel.name && n.status === 'active').map((n) => n.rep ?? 1));
    d.rep = mean([intel.rep, ...traders(d).map((t) => t.rep ?? 1)]);
  }

  phase('7 split money');
  // 7. Split money (root -> desks -> traders) and compute (root -> desks -> researchers) by reputation
  const money: Record<string, number> = {};
  const flows: Record<string, number> = {};
  const compute: Record<string, number> = {};
  // The pool is what the active traders really hold now (losses stay lost); a stopped trader's frozen funds are out of it.
  const live = (d: AgentNode) => traders(d).filter((t) => tree.nodes[t.name]!.status === 'active');
  const deskValue = (d: AgentNode) => live(d).reduce((s, t) => s + (values[t.name] ?? 0), 0);
  // Each network has its own pool: its desks' values plus its root's free tUSD there (deposits; a balance that cannot be
  // read counts as 0 this epoch). Money never crosses chains: a Hedera desk is never funded from the Sepolia root.
  const freeOf = typeof deps.rootFreeUsd === 'function' ? { hedera: deps.rootFreeUsd } : (deps.rootFreeUsd ?? {});
  const deskMoney: Record<string, number> = {};
  for (const v of ['hedera', 'sepolia'] as const) {
    const on = desks.filter((d) => (d.venue ?? 'hedera') === v);
    if (!on.length) continue;
    let free = 0;
    const read = freeOf[v];
    if (read) {
      try {
        const f = await read();
        free = Number.isFinite(f) ? Math.max(0, f) : 0;
      } catch (e) {
        await ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { check: 'root-free-balance', network: v, error: String(e).slice(0, 160) } });
      }
    }
    Object.assign(deskMoney, splitByReputation(on.map((d) => ({ id: d.name, rep: d.rep ?? 1 })), Math.floor(on.reduce((s, d) => s + deskValue(d), 0) + free), floor * 3));
  }
  const deskCompute = splitByReputation(desks.map((d) => ({ id: d.name, rep: d.rep ?? 1 })), pool, 4);
  // One step per trader. Hedera and Sepolia steps run side by side (separate root wallets); steps on the same chain
  // run one after another, because each chain's root sends must stay in nonce order.
  const steps: { t: AgentNode; C: number }[] = [];
  for (const d of desks) {
    const ts = live(d);
    const share = splitByReputation(ts.map((t) => ({ id: t.name, rep: t.rep ?? 1 })), deskMoney[d.name]!, floor);
    for (const t of ts) steps.push({ t, C: share[t.name]! });
  }
  const step = async ({ t, C }: { t: AgentNode; C: number }) => {
      const tStart = Date.now();
      const writes: string[] = [];
      try {
      if (deps.fuel && (t.venue ?? 'hedera') === 'hedera') await deps.fuel(t.hederaAccountId);
      if (deps.sepoliaFuel && t.venue === 'sepolia') await deps.sepoliaFuel(t.evmAddress);
      money[t.name] = C;
      const venue = venues[t.venue ?? 'hedera'];
      const val = await venue.value(t.evmAddress);
      let nonAllowance = val.usd - (val.parts.allowance ?? 0);
      // A trader holding more than its new share hands surplus cash back to the root (positions are never forced shut here)
      const over = Math.floor((val.usd - C) * 100) / 100;
      const give = Math.min(over, Math.floor((val.parts.usd ?? 0) * 100) / 100);
      if (give > 0.01) {
        writes.push('refund');
        await venue.refund({ key: ctx.store.keys.get(t.name).toStringRaw(), address: t.evmAddress, account: t.hederaAccountId }, give);
        nonAllowance -= give;
      }
      const node = tree.nodes[t.name]!;
      // Each write is a chain transaction (5-24 s, one at a time per chain). The registry caps are spending ceilings, so
      // they are written with headroom and only rewritten when the share outgrows them or falls far below them.
      const cap = node.capUsd ?? node.limit ?? 0;
      if (C > cap || C < cap * CAP_SHRINK || node.capLeverage !== MAX_LEVERAGE) {
        writes.push('caps');
        const newCap = Math.round(C * CAP_HEADROOM * 100) / 100;
        await venue.registerAgent(t.evmAddress, { maxPerSwapUsd: newCap, maxPerDayUsd: newCap * 2, maxLeverage: t.instrument === 'perps' ? MAX_LEVERAGE : 1 });
        node.capLeverage = MAX_LEVERAGE;
        node.capUsd = newCap;
      }
      node.limit = C;
      const newAllowance = Math.max(0, Math.floor((C - nonAllowance) * 100) / 100);
      let allowanceNow = val.parts.allowance ?? 0;
      if (Math.abs(newAllowance - allowanceNow) > 0.5) {
        writes.push('allow');
        await venue.allow(t.evmAddress, newAllowance);
        allowanceNow = newAllowance;
      }
      // money the root moved in (+) or took back (-): not trading P&L, so reports subtract it
      flows[t.name] = Math.round((nonAllowance + allowanceNow - val.usd) * 100) / 100;
      // The stop-loss baseline moves by exactly the money moved: new money joins it, money taken back (by refund OR by a
      // smaller allowance) leaves it. Before, a cut allowance left V0 high and the floor tripped a false stop-loss.
      if (node.risk) node.risk.V0 = Math.max(0, Math.round((node.risk.V0 + flows[t.name]!) * 100) / 100);
      // next epoch's return starts from the value AFTER reallocation, so new money is not mistaken for skill
      node.lastValue = Math.round((nonAllowance + allowanceNow) * 100) / 100;
      deps.onTrader?.(t.name, Date.now() - tStart, writes);
      } catch (e) {
        // one trader's failed transfer must not abort the whole epoch (the old limit stays until the next one)
        await ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { check: 'epoch-trader-step', trader: t.name, error: String(e).slice(0, 160) } });
      }
  };
  const byChain = new Map<string, typeof steps>();
  for (const s of steps) byChain.set(s.t.venue ?? 'hedera', [...(byChain.get(s.t.venue ?? 'hedera') ?? []), s]);
  await Promise.all([...byChain.values()].map(async (chain) => { for (const s of chain) await step(s); }));
  for (const d of desks) {
    // the smart-money researcher makes no model calls, so model compute goes to the researchers that do
    const rs = Object.values(tree.nodes).filter((n) => n.role === 'researcher' && n.durable !== false && n.status === 'active' && n.team === d.team && (n.source ?? n.topic) !== 'smart');
    const rsShare = splitByReputation(rs.map((r) => ({ id: r.name, rep: r.rep ?? 1 })), deskCompute[d.name]!, 4);
    // each researcher shares its compute with the branches that survived below it, by reputation, all the way down
    for (const r of rs) flowCompute(tree, r.name, rsShare[r.name]!, compute);
  }

  phase('8 risk');
  // 8. Risk recovers by 5 % per clean epoch
  const risk = tree.risk ?? { rho: 1, cleanEpochs: 0 };
  if (stopped.length === 0) {
    risk.cleanEpochs += 1;
    risk.rho = Math.min(1, risk.rho * 1.05);
  }
  tree.risk = risk;
  tree.lastPrices = { ...tree.lastPrices, ...prices };
  tree.epoch = epoch;
  save();

  phase('ens writes');
  if (deps.writeEns !== false && !deps.skipSlowWrites) {
    for (const d of desks) {
      for (const n of [d, ...traders(d)]) {
        // a flaky Sepolia RPC must not abort the epoch: the records catch up next epoch
        try {
          await ctx.ens.setRecords(n.name, { text: { 'hatchery.rep': (n.rep ?? 1).toFixed(3), limit: String(n.limit), status: n.status, 'hatchery.generation': String(n.generation ?? 0) } });
        } catch (e) {
          await ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { check: 'ens-write', name: n.name, error: String(e).slice(0, 120) } });
        }
      }
    }
  }

  phase('erc8004 feedback');
  // Public reputation: each registered trader's return goes to the ERC-8004 registry (never blocks the epoch)
  const feedback: Record<string, string> = {};
  if (deps.feedback && !deps.skipSlowWrites) {
    for (const [name, r] of Object.entries(returns)) {
      const id = tree.nodes[name]?.erc8004Id;
      if (id === undefined) continue;
      try {
        feedback[name] = await deps.feedback.give(id, name, r, epoch);
      } catch (e) {
        feedback[name] = 'failed';
        await ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { check: 'reputation-feedback', trader: name, error: String(e).slice(0, 120) } });
      }
    }
  }

  phase('done');
  const reputations = Object.fromEntries(Object.values(tree.nodes).filter((n) => n.rep !== undefined).map((n) => [n.name, n.rep!]));
  const summary: EpochV2Summary = { epoch, rho: risk.rho, values, returns, reputations, money, flows, compute, stopped, tookProfit, closed, feedback, survived: kept, deepest: deepestDepth(tree), cut, reborn };
  await ctx.log({ agent: tree.root, kind: 'realloc', ts: now(), data: { epoch, rho: risk.rho, money, compute, stopped, closed } });
  return summary;
}
