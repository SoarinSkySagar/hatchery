import type { AgentNode, Tree } from './types';

/**
 * Task nodes (spec 5): short-lived researchers and debaters. They hold nothing, have no chain identity of their
 * own and speak through their host's topics (the host signs). They still appear in the tree, the logs and the proofs.
 */
export function createTaskNode(
  tree: Tree,
  host: AgentNode,
  label: string,
  role: 'researcher' | 'debater',
  extra: Partial<AgentNode>,
): AgentNode {
  const node: AgentNode = {
    name: `${label}.${host.name}`,
    label,
    role,
    parent: host.name,
    team: host.team,
    hederaAccountId: host.hederaAccountId,
    evmAddress: host.evmAddress,
    topics: { ...host.topics },
    status: 'active',
    limit: 0,
    fitness: 0,
    strikes: 0,
    generation: host.generation,
    genome: {},
    durable: false,
    rep: 1,
    compute: 0,
    depth: (host.depth ?? 0) + 1,
    venue: host.venue,
    ...extra,
  };
  tree.nodes[node.name] = node;
  return node;
}

/**
 * Retire every task node hosted (directly or deeper) under `hostName`, except those in `keep`; durable nodes are left
 * alone. A kept node goes too when a task node above it is retired, so a branch never hangs off a dead parent.
 */
export function retireTaskNodes(tree: Tree, hostName: string, keep: Set<string> = new Set()): string[] {
  const kept = (n: AgentNode): boolean => {
    for (let x: AgentNode | undefined = n; x && x.durable === false; x = x.parent ? tree.nodes[x.parent] : undefined) if (!keep.has(x.name)) return false;
    return true;
  };
  const retired: string[] = [];
  for (const n of Object.values(tree.nodes)) {
    if (n.durable === false && n.status !== 'pruned' && n.name.endsWith(`.${hostName}`) && !kept(n)) {
      n.status = 'pruned';
      retired.push(n.name);
    }
  }
  return retired;
}

/** The durable node that signs for `node` (task nodes have no key of their own): itself, or its nearest durable ancestor. */
export function signerNameFor(tree: Tree, node: AgentNode): string {
  let n: AgentNode | undefined = node;
  while (n && n.durable === false && n.parent) n = tree.nodes[n.parent];
  return (n ?? node).name;
}

/** The nearest ancestor with the given role (for example the intel manager above a researcher). */
export function ancestorWithRole(tree: Tree, node: AgentNode, role: AgentNode['role']): AgentNode | undefined {
  let n: AgentNode | undefined = node.parent ? tree.nodes[node.parent] : undefined;
  while (n && n.role !== role) n = n.parent ? tree.nodes[n.parent] : undefined;
  return n;
}
