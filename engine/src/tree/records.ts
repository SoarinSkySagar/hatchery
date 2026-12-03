import type { AgentNode } from './types';

export const HEDERA_TESTNET_COINTYPE = 2147483944;

/** Text keys the engine writes on an agent's ENS name; pruning clears them. */
export const AGENT_TEXT_KEYS = [
  'role', 'parent', 'generation', 'status', 'limit', 'fitness', 'description', 'agent-endpoint[web]', 'hatchery.team', 'hatchery.stack', 'hatchery.parent-team',
];

export function recordsFor(node: AgentNode, apiUrl: string, extra: Record<string, string> = {}) {
  const text: Record<string, string> = {
    role: node.role,
    parent: node.parent ?? '',
    generation: String(node.generation),
    status: node.status,
    limit: String(node.limit),
    fitness: String(node.fitness),
    description: `Hatchery ${node.role} agent${node.team ? ` of team ${node.team}` : ''}`,
    'agent-endpoint[web]': `${apiUrl}/agents/${node.name}.json`,
    ...(node.team ? { 'hatchery.team': node.team } : {}),
    ...extra,
  };
  const addr: Record<number, `0x${string}`> = { [HEDERA_TESTNET_COINTYPE]: node.evmAddress };
  if (node.sepoliaAddress) addr[60] = node.sepoliaAddress;
  return { text, addr };
}
