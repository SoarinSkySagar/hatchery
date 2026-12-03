import { Report } from '../messages/schema';
import { canPost } from '../tree/rules';
import { type AgentDeps, logTo, mustNode, treeOf } from './common';

/** Read the outside world once, validate, and report to the team lead. Holds no money. */
export async function utilityTick(deps: AgentDeps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const me = mustNode(tree, name);
  const stack = tree.stacks?.[me.team ?? ''];
  if (!stack || me.status !== 'active') return;
  const block = deps.registry.utilityBlock(stack.utility.block);
  if (!block) return;

  let report;
  try {
    report = Report.parse(await block.fetch(stack.utility.params, stack.genome));
  } catch (e) {
    await logTo(deps, name, 'report-rejected', { reason: 'fetch-or-schema', error: String(e).slice(0, 160) });
    return;
  }
  const lead = mustNode(tree, me.parent!);
  const topic = { kind: 'reports' as const, owner: lead.name };
  if (!canPost(me, topic, tree)) return;
  const txId = await deps.ctx.hedera.postMessage(lead.topics.reports!, deps.ctx.store.keys.get(name), report);
  await logTo(deps, name, 'report', { kind: report.kind, subject: report.subject, value: report.value }, txId);
}
