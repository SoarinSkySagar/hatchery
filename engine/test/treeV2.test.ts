import { expect, test } from 'vitest';
import { canPost } from '../src/tree/rules';
import { createTaskNode, retireTaskNodes } from '../src/tree/taskNodes';
import { fixtureTree } from './fixtures';

test('peers: a child may post to its parent peers topic', () => {
  const f = fixtureTree();
  expect(canPost(f.news_alpha, { kind: 'peers', owner: f.alpha.name }, f.tree)).toBe(true);
  expect(canPost(f.trader_alpha, { kind: 'peers', owner: f.alpha.name }, f.tree)).toBe(true);
});

test('peers: a cousin or the parent itself may not', () => {
  const f = fixtureTree();
  expect(canPost(f.trader_beta, { kind: 'peers', owner: f.alpha.name }, f.tree)).toBe(false);
  expect(canPost(f.alpha, { kind: 'peers', owner: f.alpha.name }, f.tree)).toBe(false);
});

test('a task node inherits its host identity and sits one level deeper', () => {
  const f = fixtureTree();
  const host = { ...f.news_alpha, role: 'researcher' as const, depth: 3 };
  f.tree.nodes[host.name] = host;
  const t = createTaskNode(f.tree, host, 'etf-flows', 'researcher', { topic: 'etf flows' });
  expect(t.name).toBe(`etf-flows.${host.name}`);
  expect(t.parent).toBe(host.name);
  expect(t.hederaAccountId).toBe(host.hederaAccountId);
  expect(t.topics).toEqual(host.topics);
  expect(t.depth).toBe(4);
  expect(t.durable).toBe(false);
  expect(t.rep).toBe(1);
  expect(f.tree.nodes[t.name]).toBe(t);
});

test('a debater keeps its side', () => {
  const f = fixtureTree();
  const t = createTaskNode(f.tree, f.news_alpha, 'bull', 'debater', { side: 'bull' });
  expect(t.side).toBe('bull');
  expect(t.role).toBe('debater');
});

test('retire marks only that host task children as pruned', () => {
  const f = fixtureTree();
  const a = createTaskNode(f.tree, f.news_alpha, 'x', 'researcher', {});
  const b = createTaskNode(f.tree, f.trader_alpha, 'y', 'researcher', {});
  expect(retireTaskNodes(f.tree, f.news_alpha.name)).toEqual([a.name]);
  expect(f.tree.nodes[a.name]!.status).toBe('pruned');
  expect(f.tree.nodes[b.name]!.status).toBe('active');
  expect(f.tree.nodes[f.news_alpha.name]!.status).toBe('active'); // durable host untouched
});
