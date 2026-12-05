import { Command, EmbassyReport, Forecast } from '../messages/schema';
import { mergeForecasts } from '../research/merge';
import { buyerFill, buyerPlace } from '../traders/buyer';
import { situation, type V2Deps } from '../traders/common';
import { perpsAct } from '../traders/perps';
import { spotAct } from '../traders/spot';
import { acceptsInput } from '../tree/rules';
import { logTo, mustNode, now, readNew, treeOf } from './common';

export type { V2Deps };

/** Intel merges its researchers' forecasts (weighted by reputation) into one report for the desk. */
export async function intelTick(deps: V2Deps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const intel = mustNode(tree, name);
  const desk = mustNode(tree, intel.parent!);
  const latest = new Map<string, Forecast>();
  for (const m of await readNew(deps, name, intel.topics.reports!)) {
    const f = Forecast.safeParse(m.json);
    if (!f.success) {
      await logTo(deps, name, 'report-rejected', { seq: m.seq, issues: f.error.issues.slice(0, 2).map((i) => i.message) });
      continue;
    }
    latest.set(f.data.by, f.data);
  }
  // Outside forecasts the embassy bought: read-only (reports topic of the embassy), validated by the scout, and counted at
  // half the weight of an own researcher, scaled by what we think of that peer. They reach money only through this merge.
  const spec = tree.desks?.[desk.team ?? ''] as { asset: 'ETH' | 'HBAR' } | undefined;
  const embTopic = tree.nodes[`embassy.${tree.root}`]?.topics.reports;
  if (embTopic && spec) {
    for (const m of await readNew(deps, name, embTopic)) {
      const r = EmbassyReport.safeParse(m.json);
      if (r.success && r.data.kind === 'outside-forecast' && r.data.forecast.asset === spec.asset && tree.peers?.[r.data.peer]) latest.set(r.data.forecast.by, r.data.forecast);
    }
  }
  const weight = (by: string) => (by.startsWith('peer:') ? 0.5 * (tree.peers?.[by.slice(5)]?.rep ?? 0) : (tree.nodes[by]?.rep ?? 1));
  const merged = mergeForecasts([...latest.values()].map((f) => ({ f, rep: weight(f.by) })));
  if (!merged) return;
  const out: Forecast = { ...merged, by: name, epoch: tree.epoch, ts: now() };
  const txId = await deps.ctx.hedera.postMessage(desk.topics.reports!, deps.ctx.store.keys.get(name), out);
  await logTo(deps, name, 'report', { direction: out.direction, confidence: out.confidence, from: latest.size }, txId);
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
