import type { AgentNode, Tree } from './types';

export interface TopicRef {
  kind: 'commands' | 'reports' | 'log' | 'commons' | 'peers';
  /** Name of the agent the topic belongs to; null for the commons. */
  owner: string | null;
}

export function childrenOf(name: string, tree: Tree): AgentNode[] {
  return Object.values(tree.nodes).filter((n) => n.parent === name && n.status !== 'pruned');
}

/**
 * Who may submit to a topic:
 * - commands: only the owner (the parent speaks to its children)
 * - reports:  only the owner's children (children report up)
 * - log:      only the owner
 * - commons:  anyone (information only)
 * - peers:    the owner's children share findings with each other (information only; the owner decides)
 */
export function canPost(from: AgentNode, topic: TopicRef, tree: Tree): boolean {
  if (from.status !== 'active') return false;
  switch (topic.kind) {
    case 'commons':
      return true;
    case 'commands':
    case 'log':
      return topic.owner === from.name;
    case 'reports':
    case 'peers':
      return topic.owner !== null && childrenOf(topic.owner, tree).some((c) => c.name === from.name);
  }
}

/** A trader acts only on commands from its own parent. */
export function acceptsInput(trader: AgentNode, topic: TopicRef): boolean {
  return topic.kind === 'commands' && trader.parent !== null && topic.owner === trader.parent;
}
