import { EmbassyReport, Forecast } from '../messages/schema';
import { brier, forecastRep, traderRep } from '../policy/reputation';
import { splitByReputation } from '../policy/split';
import type { EngineCtx } from '../tree/ports';
import type { EnsQueue } from '../tree/ensQueue';
import type { FeedbackPort } from '../identity/reputation';
import { retireTaskNodes } from '../tree/taskNodes';
import type { AgentNode } from '../tree/types';
import { now } from './common';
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
  /** Posts each registered trader's epoch return to the ERC-8004 Reputation Registry. */
  feedback?: FeedbackPort;
}

export interface EpochV2Summary {
  epoch: number;
  rho: number;
  values: Record<string, number>;
  returns: Record<string, number>;
  reputations: Record<string, number>;
  money: Record<string, number>;
  compute: Record<string, number>;
  stopped: string[];
  tookProfit: string[];
  closed: string[];
  /** Trader name -> feedback transaction, or 'failed'. */
  feedback: Record<string, string>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 1);

/**
 * One epoch of the v2 tree (spec 6): value traders -> stop-loss and take-profit -> score forecasts against the real
 * move -> update reputations -> split money and compute by reputation -> close weak research nodes -> recover risk.
 */
export async function runEpochV2(ctx: EngineCtx, deps: EpochV2Deps): Promise<EpochV2Summary> {
  const pool = deps.computePool ?? 120;
  const floor = deps.floorUsd ?? 20;
  const repFloor = deps.repFloor ?? 0.2;
  const { venues } = deps;
  let tree = ctx.store.load()!;
  const advance = deps.advanceEpoch !== false;
  const epoch = advance ? tree.epoch + 1 : tree.epoch;
  const desks = Object.values(tree.nodes).filter((n) => n.role === 'desk' && n.status === 'active');
  const traders = (d: AgentNode) => Object.values(tree.nodes).filter((n) => n.parent === d.name && n.role === 'trader' && n.status === 'active');

  // 1. Value every active trader
  const values: Record<string, number> = {};
  for (const d of desks) for (const t of traders(d)) values[t.name] = (await venues[t.venue ?? 'hedera'].value(t.evmAddress)).usd;

  // 2. Stop-loss and take-profit
  const warden = new Warden(ctx, venues);
  const { stopped, tookProfit } = await warden.check(values);
  tree = ctx.store.load()!;

  // 3. Trader reputation from this epoch's return
  const returns: Record<string, number> = {};
  for (const d of desks) for (const t of traders(d)) {
    const prev = t.lastValue ?? t.risk?.V0 ?? values[t.name]!;
    const r = prev > 0 ? (values[t.name]! - prev) / prev : 0;
    returns[t.name] = r;
    tree.nodes[t.name]!.rep = traderRep(t.rep ?? 1, r);
    tree.nodes[t.name]!.lastValue = values[t.name];
  }

  // 4. Forecasts scored against the real price move since the last epoch
  const prices: Partial<Record<'ETH' | 'HBAR', number>> = {};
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
      for (const m of await ctx.hedera.readMessages(intel.topics.reports, 0)) {
        const f = Forecast.safeParse(m.json);
        if (f.success && f.data.by !== intel.name) latest.set(f.data.by, f.data);
      }
      for (const [by, f] of latest) {
        const n = tree.nodes[by];
        if (n) n.rep = forecastRep(n.rep ?? 1, brier(f.direction, f.confidence, up));
      }
    }
  }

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

  // 5. Close research nodes that stay below the reputation floor; retire this epoch's task nodes
  const closed: string[] = [];
  for (const n of Object.values(tree.nodes)) {
    if (n.role !== 'researcher' || n.durable === false || n.status !== 'active') continue;
    n.lowRepEpochs = (n.rep ?? 1) < repFloor ? (n.lowRepEpochs ?? 0) + 1 : 0;
    if (n.lowRepEpochs >= 2) {
      n.status = 'pruned';
      closed.push(n.name);
    }
  }
  for (const d of desks) for (const gone of retireTaskNodes(tree, d.name)) deps.ensQueue?.enqueue({ op: 'remove', name: gone });

  // 6. Manager reputation: the mean of what they manage
  for (const d of desks) {
    const intel = Object.values(tree.nodes).find((n) => n.parent === d.name && n.role === 'intel')!;
    intel.rep = mean(Object.values(tree.nodes).filter((n) => n.parent === intel.name && n.status === 'active').map((n) => n.rep ?? 1));
    d.rep = mean([intel.rep, ...traders(d).map((t) => t.rep ?? 1)]);
  }

  // 7. Split money (root -> desks -> traders) and compute (root -> desks -> researchers) by reputation
  const money: Record<string, number> = {};
  const compute: Record<string, number> = {};
  // The pool is what the active traders really hold now (losses stay lost); a stopped trader's frozen funds are out of it.
  const live = (d: AgentNode) => traders(d).filter((t) => tree.nodes[t.name]!.status === 'active');
  const deskValue = (d: AgentNode) => live(d).reduce((s, t) => s + (values[t.name] ?? 0), 0);
  const deskMoney = splitByReputation(desks.map((d) => ({ id: d.name, rep: d.rep ?? 1 })), Math.floor(desks.reduce((s, d) => s + deskValue(d), 0)), floor * 3);
  const deskCompute = splitByReputation(desks.map((d) => ({ id: d.name, rep: d.rep ?? 1 })), pool, 4);
  for (const d of desks) {
    const ts = live(d);
    const share = splitByReputation(ts.map((t) => ({ id: t.name, rep: t.rep ?? 1 })), deskMoney[d.name]!, floor);
    for (const t of ts) {
      const C = share[t.name]!;
      money[t.name] = C;
      const venue = venues[t.venue ?? 'hedera'];
      const val = await venue.value(t.evmAddress);
      let nonAllowance = val.usd - (val.parts.allowance ?? 0);
      // A trader holding more than its new share hands surplus cash back to the root (positions are never forced shut here)
      const over = Math.floor((val.usd - C) * 100) / 100;
      const give = Math.min(over, Math.floor((val.parts.usd ?? 0) * 100) / 100);
      if (give > 0.01) {
        await venue.refund({ key: ctx.store.keys.get(t.name).toStringRaw(), address: t.evmAddress, account: t.hederaAccountId }, give);
        nonAllowance -= give;
      }
      const node = tree.nodes[t.name]!;
      if (node.risk && C > val.usd) node.risk.V0 += C - val.usd; // new money joins the baseline
      else if (node.risk && give > 0.01) node.risk.V0 = Math.max(0, node.risk.V0 - give); // pulled-back money leaves it, so the floor does not trip
      node.limit = C;
      await venue.registerAgent(t.evmAddress, { maxPerSwapUsd: C, maxPerDayUsd: C * 2, maxLeverage: t.instrument === 'perps' ? 3 : 1 });
      await venue.allow(t.evmAddress, Math.max(0, Math.floor((C - nonAllowance) * 100) / 100));
    }
    const rs = Object.values(tree.nodes).filter((n) => n.role === 'researcher' && n.durable !== false && n.status === 'active' && n.team === d.team);
    const rsShare = splitByReputation(rs.map((r) => ({ id: r.name, rep: r.rep ?? 1 })), deskCompute[d.name]!, 4);
    for (const r of rs) { r.compute = rsShare[r.name]!; compute[r.name] = rsShare[r.name]!; }
  }

  // 8. Risk recovers by 5 % per clean epoch
  const risk = tree.risk ?? { rho: 1, cleanEpochs: 0 };
  if (stopped.length === 0) {
    risk.cleanEpochs += 1;
    risk.rho = Math.min(1, risk.rho * 1.05);
  }
  tree.risk = risk;
  tree.lastPrices = { ...tree.lastPrices, ...prices };
  tree.epoch = epoch;
  ctx.store.save(tree);

  if (deps.writeEns !== false) {
    for (const d of desks) {
      for (const n of [d, ...traders(d)]) {
        await ctx.ens.setRecords(n.name, { text: { 'hatchery.rep': (n.rep ?? 1).toFixed(3), limit: String(n.limit), status: n.status } });
      }
    }
  }

  // Public reputation: each registered trader's return goes to the ERC-8004 registry (never blocks the epoch)
  const feedback: Record<string, string> = {};
  if (deps.feedback) {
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

  const reputations = Object.fromEntries(Object.values(tree.nodes).filter((n) => n.rep !== undefined).map((n) => [n.name, n.rep!]));
  const summary: EpochV2Summary = { epoch, rho: risk.rho, values, returns, reputations, money, compute, stopped, tookProfit, closed, feedback };
  await ctx.log({ agent: tree.root, kind: 'realloc', ts: now(), data: { epoch, rho: risk.rho, money, compute, stopped, closed } });
  return summary;
}
