import { expect, test } from 'vitest';
import { acceptsInput, canPost, childrenOf } from '../src/tree/rules';
import { fixtureTree } from './fixtures';

const f = fixtureTree();

test('parent may post to its own commands topic', () =>
  expect(canPost(f.root, { kind: 'commands', owner: f.root.name }, f.tree)).toBe(true));
test('child may not post to parent commands', () =>
  expect(canPost(f.alpha, { kind: 'commands', owner: f.root.name }, f.tree)).toBe(false));
test('sibling may not post to sibling commands', () =>
  expect(canPost(f.news_alpha, { kind: 'commands', owner: f.trader_alpha.name }, f.tree)).toBe(false));
test('children may post to parent reports', () =>
  expect(canPost(f.news_alpha, { kind: 'reports', owner: f.alpha.name }, f.tree)).toBe(true));
test('cousin may not post to another family reports', () =>
  expect(canPost(f.trader_beta, { kind: 'reports', owner: f.alpha.name }, f.tree)).toBe(false));
test('only the agent posts to its own log', () => {
  expect(canPost(f.news_alpha, { kind: 'log', owner: f.trader_alpha.name }, f.tree)).toBe(false);
  expect(canPost(f.news_alpha, { kind: 'log', owner: f.news_alpha.name }, f.tree)).toBe(true);
});
test('anyone may post to commons', () =>
  expect(canPost(f.trader_beta, { kind: 'commons', owner: null }, f.tree)).toBe(true));
test('elder child may report to root like any child', () =>
  expect(canPost(f.elder, { kind: 'reports', owner: f.root.name }, f.tree)).toBe(true));
test('a pruned or paused agent cannot post', () => {
  const paused = { ...f.news_alpha, status: 'paused' as const };
  expect(canPost(paused, { kind: 'reports', owner: f.alpha.name }, f.tree)).toBe(false);
});
test('trader accepts only its parent commands', () => {
  expect(acceptsInput(f.trader_alpha, { kind: 'commands', owner: f.alpha.name })).toBe(true);
  expect(acceptsInput(f.trader_alpha, { kind: 'commons', owner: null })).toBe(false);
  expect(acceptsInput(f.trader_alpha, { kind: 'commands', owner: f.root.name })).toBe(false);
});
test('childrenOf skips pruned agents', () => {
  expect(childrenOf(f.alpha.name, f.tree).map((n) => n.label).sort()).toEqual(['news', 'trader']);
  const t = structuredClone(f.tree);
  t.nodes[f.news_alpha.name]!.status = 'pruned';
  expect(childrenOf(f.alpha.name, t).map((n) => n.label)).toEqual(['trader']);
});
