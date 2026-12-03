import { Command, Report, type Decision } from '../messages/schema';
import { acceptsInput } from '../tree/rules';
import { type AgentDeps, logTo, mustNode, now, readNew, treeOf } from './common';

/**
 * The only agent that spends. It reads one topic: its parent's `commands`. Every decision passes the guardrail
 * (known action, amount <= min(maxTrade, remaining allowance)) before any money moves; Hedera enforces the cap again.
 */
export async function traderTick(deps: AgentDeps, name: string): Promise<void> {
  const tree = treeOf(deps);
  const me = mustNode(tree, name);
  const lead = mustNode(tree, me.parent!);
  const stack = tree.stacks?.[me.team ?? ''];
  if (!stack || me.status !== 'active') return;
  const block = deps.registry.traderBlock(stack.trader.block);
  if (!block) return;

  const topic = { kind: 'commands' as const, owner: lead.name };
  if (!acceptsInput(me, topic)) return;
  const { hedera } = deps.ctx;
  const key = deps.ctx.store.keys.get(name);
  const base = { owner: deps.ctx.rootAccountId, account: me.hederaAccountId, key, params: stack.trader.params };

  for (const m of await readNew(deps, name, lead.topics.commands!)) {
    const c = Command.safeParse(m.json);
    if (!c.success) continue;
    switch (c.data.type) {
      case 'pause': deps.halted.set(name, 'paused'); continue;
      case 'resume': deps.halted.delete(name); continue;
      case 'exit': deps.halted.set(name, 'exited'); continue;
      case 'set-limit': continue; // limits move only through the root's allowance
      case 'brief': break;
    }
    if (deps.halted.has(name)) continue;
    const brief = Report.safeParse(c.data.payload);
    if (!brief.success) continue;

    const remaining = await hedera.remainingAllowance(deps.ctx.rootAccountId, me.hederaAccountId);
    const state = block.state ? await block.state(base) : null;
    const d: Decision = await deps.llm.decide({
      brief: brief.data, state, genome: me.genome, prompt: stack.trader.prompt,
      maxTrade: stack.trader.maxTrade, remaining, actions: block.actions,
    });
    await logTo(deps, name, 'decision', d);
    if (d.action === 'none') continue;

    const cap = Math.min(stack.trader.maxTrade, remaining);
    if (!block.actions.includes(d.action)) {
      await logTo(deps, name, 'refused', { reason: 'unknown-action', decision: d });
    } else if (d.amount > cap) {
      await logTo(deps, name, 'refused', { reason: d.amount > stack.trader.maxTrade ? 'above-maxTrade' : 'above-allowance', cap, decision: d });
    } else {
      try {
        const drawTx = d.amount > 0 ? await hedera.drawHbar(deps.ctx.rootAccountId, me.hederaAccountId, key, d.amount) : null;
        const txId = await block.execute(d, { ...base, drawTx });
        await logTo(deps, name, 'action', { decision: d, drawTx, at: now() }, txId);
      } catch (e) {
        await logTo(deps, name, 'refused', { reason: 'rejected-on-chain', error: String(e).slice(0, 160), decision: d });
      }
    }
  }
}
