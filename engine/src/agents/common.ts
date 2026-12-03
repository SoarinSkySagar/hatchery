import type { BlockRegistry } from '../blocks/registry';
import type { Llm } from '../llm/client';
import type { LogEntry } from '../messages/schema';
import type { EngineCtx } from '../tree/ports';
import type { AgentNode, Tree } from '../tree/types';

/** Shared state for all agent loops in one engine process. */
export interface AgentDeps {
  ctx: EngineCtx;
  llm: Llm;
  registry: BlockRegistry;
  /** Last HCS sequence number read, per agent+topic. */
  cursors: Map<string, number>;
  /** Agents told to pause or exit by their parent. */
  halted: Map<string, 'paused' | 'exited'>;
}

export const now = () => Math.floor(Date.now() / 1000);

export function treeOf(deps: AgentDeps): Tree {
  const t = deps.ctx.store.load();
  if (!t) throw new Error('tree not initialised');
  return t;
}

export function mustNode(tree: Tree, name: string): AgentNode {
  const n = tree.nodes[name];
  if (!n) throw new Error(`unknown agent ${name}`);
  return n;
}

export async function readNew(deps: AgentDeps, agent: string, topic: string) {
  const k = `${agent}|${topic}`;
  const msgs = await deps.ctx.hedera.readMessages(topic, deps.cursors.get(k) ?? 0);
  if (msgs.length) deps.cursors.set(k, msgs[msgs.length - 1]!.seq);
  return msgs;
}

export const logTo = (deps: AgentDeps, agent: string, kind: LogEntry['kind'], data: unknown, txId?: string) =>
  deps.ctx.log({ agent, kind, data, ...(txId ? { txId } : {}), ts: now() });
