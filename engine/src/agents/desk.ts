import { Command, EmbassyReport, Forecast } from '../messages/schema';
import { mergeForecasts } from '../research/merge';
import { planDecision } from '../research/plan';
import { buyerFill, buyerPlace } from '../traders/buyer';
import { situation, type V2Deps } from '../traders/common';
import { perpsAct } from '../traders/perps';
import { spotAct } from '../traders/spot';
import { acceptsInput } from '../tree/rules';
import { logTo, mustNode, now, readNew, treeOf } from './common';

export type { V2Deps };

/** What intel holds between ticks: each source's latest forecast this epoch, and when it last planned. */
interface IntelState { epoch: number; latest: Map<string, Forecast>; pending: boolean; lastPlanAt: number }
const intelStates = new WeakMap<object, Map<string, IntelState>>();
/** One planning call per intel per this many seconds at most. */
export const PLAN_EVERY_SEC = 240;

/**
 * Intel plans the desk's call (docs/superpowers/specs/2026-12-06-smart-money-design.md): it keeps every researcher's
 * latest forecast of the epoch, groups them into smart money, news (with its branches) and outside peers (social is
 * left out of the decision), and lets one planning call relate the groups. Outside peers count at half weight, scaled
 * by our reputation of them; without a usable plan the reputation-weighted merge decides.
 */
export async function intelTick(deps: V2Deps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const intel = mustNode(tree, name);
  const desk = mustNode(tree, intel.parent!);
  const byDeps = intelStates.get(deps.cursors) ?? new Map<string, IntelState>();
  intelStates.set(deps.cursors, byDeps);
  let st = byDeps.get(name);
  if (!st || st.epoch !== tree.epoch) byDeps.set(name, (st = { epoch: tree.epoch, latest: new Map(), pending: false, lastPlanAt: st?.lastPlanAt ?? 0 }));
  const group = (f: Forecast) => (f.by.startsWith('peer:') ? 'outside' : (tree.nodes[f.by]?.source ?? tree.nodes[f.by]?.topic));
  // social is not part of the decision, so a social post alone is no reason to plan again
  const decides = (f: Forecast) => ['smart', 'news', 'outside'].includes(group(f) ?? '');
  for (const m of await readNew(deps, name, intel.topics.reports!)) {
    const f = Forecast.safeParse(m.json);
    if (!f.success) {
      await logTo(deps, name, 'report-rejected', { seq: m.seq, issues: f.error.issues.slice(0, 2).map((i) => i.message) });
      continue;
    }
    // only this epoch's calls: after a restart the topic is read from the start, and old calls must not vote
    if (f.data.epoch !== tree.epoch) continue;
    st.latest.set(f.data.by, f.data);
    if (decides(f.data)) st.pending = true;
  }
  // Outside forecasts the embassy bought: read-only (reports topic of the embassy), validated by the scout. They reach
  // money only through this step.
  const spec = tree.desks?.[desk.team ?? ''] as { asset: 'ETH' | 'HBAR' } | undefined;
  const embTopic = tree.nodes[`embassy.${tree.root}`]?.topics.reports;
  if (embTopic && spec) {
    for (const m of await readNew(deps, name, embTopic)) {
      const r = EmbassyReport.safeParse(m.json);
      if (r.success && r.data.kind === 'outside-forecast' && r.data.forecast.asset === spec.asset && tree.peers?.[r.data.peer] && r.data.forecast.epoch === tree.epoch) {
        st.latest.set(r.data.forecast.by, r.data.forecast);
        st.pending = true;
      }
    }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!st.pending || !spec || nowSec - st.lastPlanAt < PLAN_EVERY_SEC) return;

  const weight = (by: string) => (by.startsWith('peer:') ? 0.5 * (tree.peers?.[by.slice(5)]?.rep ?? 0) : (tree.nodes[by]?.rep ?? 1));
  // a node retired since it reported (an epoch closed its branch) no longer votes
  const all = [...st.latest.values()].filter((f) => f.by.startsWith('peer:') || tree.nodes[f.by]?.status === 'active');
  const of = (g: string) => all.filter((f) => group(f) === g);
  const smart = of('smart'), news = of('news'), outside = of('outside');
  st.pending = false;
  if (smart.length + news.length + outside.length === 0) return; // social alone does not make a desk call
  const merge = (fs: Forecast[]) => mergeForecasts(fs.map((f) => ({ f, rep: weight(f.by) })));
  const sum = (fs: Forecast[]) => fs.reduce((s, f) => s + Math.max(0, weight(f.by)), 0);
  const smartM = merge(smart), newsM = merge(news), outsideM = merge(outside);
  st.lastPlanAt = nowSec;
  const plan = await planDecision(deps.llm, spec.asset, {
    smart: smartM, news: news.map((f) => ({ topic: f.topic, direction: f.direction, confidence: f.confidence, rep: weight(f.by) })), newsMerged: newsM, outside: outsideM,
    weights: { smart: sum(smart), news: sum(news), outside: sum(outside) },
  });
  if (!plan) return;
  const used = [...smart, ...news, ...outside];
  const out: Forecast = {
    kind: 'forecast', asset: spec.asset, direction: plan.direction, confidence: plan.confidence, horizon: 'epoch', topic: 'plan',
    sourceHashes: [...new Set(used.flatMap((f) => f.sourceHashes))].slice(0, 10), by: name, epoch: tree.epoch, ts: now(),
  };
  const txId = await deps.ctx.hedera.postMessage(desk.topics.reports!, deps.ctx.store.keys.get(name), out);
  const brief = (f: Forecast | null) => (f ? { direction: f.direction, confidence: Math.round(f.confidence * 1000) / 1000 } : null);
  await logTo(deps, name, 'report', {
    direction: out.direction, confidence: out.confidence, from: used.length, relation: plan.relation, reasoning: plan.reasoning, fallback: plan.fallback,
    smart: brief(smartM), news: brief(newsM), outside: brief(outsideM),
  }, txId);
}

/** The desk is the only gate between research and money: validated forecasts become briefs on its commands topic. */
export async function deskTick(deps: V2Deps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const desk = mustNode(tree, name);
  for (const m of await readNew(deps, name, desk.topics.reports!)) {
    const f = Forecast.safeParse(m.json);
    if (!f.success) {
      await logTo(deps, name, 'report-rejected', { seq: m.seq, issues: f.error.issues.slice(0, 2).map((i) => i.message) });
      continue;
    }
    const txId = await deps.ctx.hedera.postMessage(desk.topics.commands!, deps.ctx.store.keys.get(name), { type: 'brief', payload: f.data, epoch: tree.epoch, ts: now() });
    await logTo(deps, name, 'brief', { direction: f.data.direction, confidence: f.data.confidence }, txId);
  }
}

/** A v2 trader: acts only on briefs from its desk, sized by CPPI exposure, and fires queued orders every tick. */
export async function traderV2Tick(deps: V2Deps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const me = mustNode(tree, name);
  if (me.status !== 'active') return;
  const desk = mustNode(tree, me.parent!);
  if (!acceptsInput(me, { kind: 'commands', owner: desk.name })) return;

  for (const m of await readNew(deps, name, desk.topics.commands!)) {
    const c = Command.safeParse(m.json);
    if (!c.success) continue;
    switch (c.data.type) {
      case 'pause': deps.halted.set(name, 'paused'); continue;
      case 'resume': deps.halted.delete(name); continue;
      case 'exit': deps.halted.set(name, 'exited'); continue;
      case 'set-limit': continue;
      case 'brief': break;
    }
    if (deps.halted.has(name)) continue;
    const f = Forecast.safeParse(c.data.payload);
    if (!f.success) continue;
    const s = await situation(deps, name);
    if (!s) continue;
    if (me.instrument === 'spot') await spotAct(deps, s, f.data);
    else if (me.instrument === 'perps') await perpsAct(deps, s, f.data);
    else if (me.instrument === 'buyer') await buyerPlace(deps, s, f.data);
  }
  if (me.instrument === 'buyer' && !deps.halted.has(name)) await buyerFill(deps, name);
}
