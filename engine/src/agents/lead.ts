import { Command, Report } from '../messages/schema';
import { type AgentDeps, logTo, mustNode, now, readNew, treeOf } from './common';

/**
 * The lead is the only gate between utility agents and the trader. Reports that fail the schema are dropped
 * and logged; valid ones become `brief` commands. Parent commands (pause/resume/exit/set-limit) are relayed down.
 */
export async function leadTick(deps: AgentDeps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const me = mustNode(tree, name);
  if (me.status !== 'active') return;
  const key = deps.ctx.store.keys.get(name);
  const post = (cmd: Command) => deps.ctx.hedera.postMessage(me.topics.commands!, key, cmd);

  // Relay the root's orders to this team
  const root = mustNode(tree, tree.root);
  for (const m of await readNew(deps, name, root.topics.commands!)) {
    const c = Command.safeParse(m.json);
    const target = (c.success ? (c.data.payload as { team?: string } | null)?.team : undefined);
    if (c.success && c.data.type !== 'brief' && (!target || target === me.team)) {
      await post(c.data);
      await logTo(deps, name, 'intervention', { relayed: c.data.type, seq: m.seq });
    }
  }

  // Validate utility reports and forward them as briefs
  for (const m of await readNew(deps, name, me.topics.reports!)) {
    const r = Report.safeParse(m.json);
    if (!r.success) {
      await logTo(deps, name, 'report-rejected', { seq: m.seq, issues: r.error.issues.slice(0, 3).map((i) => i.message) });
      continue;
    }
    const txId = await post({ type: 'brief', payload: r.data, epoch: tree.epoch, ts: now() });
    await logTo(deps, name, 'brief', { seq: m.seq, kind: r.data.kind, subject: r.data.subject }, txId);
  }
}
