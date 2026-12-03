import type { AgentNode, Role, Tree } from '../src/tree/types';

const D = 'hatchery.eth';
function node(label: string, role: Role, parent: string | null, team?: string): AgentNode {
  const name = parent ? `${label}.${parent}` : label;
  return {
    name, label, role, parent, team, hederaAccountId: '0.0.1', evmAddress: '0x0000000000000000000000000000000000000001',
    topics: { log: '0.0.2' }, status: 'active', limit: 0, fitness: 0, strikes: 0, generation: 0, genome: {},
  };
}

export function fixtureTree() {
  const root = node(D, 'root', null);
  const elder = node('elder', 'elder', root.name);
  const alpha = node('alpha', 'lead', root.name, 'alpha');
  const beta = node('beta', 'lead', root.name, 'beta');
  const news_alpha = node('news', 'utility', alpha.name, 'alpha');
  const trader_alpha = node('trader', 'trader', alpha.name, 'alpha');
  const trader_beta = node('trader', 'trader', beta.name, 'beta');
  const all = [root, elder, alpha, beta, news_alpha, trader_alpha, trader_beta];
  const tree: Tree = {
    root: root.name, nodes: Object.fromEntries(all.map((n) => [n.name, n])),
    commonsTopic: '0.0.9', epoch: 0, budget: 1000,
  };
  return { tree, root, elder, alpha, beta, news_alpha, trader_alpha, trader_beta };
}
