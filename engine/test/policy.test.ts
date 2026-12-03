import { expect, test } from 'vitest';
import { healthFitness, pnlFitness } from '../src/policy/fitness';
import { mulberry32, mutate } from '../src/policy/mutate';
import { reallocate, type TeamScore } from '../src/policy/reallocate';

const t = (team: string, fitness: number, strikes = 0, paused = false): TeamScore => ({ team, fitness, strikes, paused });
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

test('fitness clamps', () => {
  expect(pnlFitness(50, 100)).toBe(0.5);
  expect(pnlFitness(-300, 100)).toBe(-1);
  expect(pnlFitness(10, 0)).toBe(0);
  expect(healthFitness(1.5)).toBe(1);
  expect(healthFitness(1.3)).toBeCloseTo(0.5);
  expect(healthFitness(0.9)).toBeCloseTo(-0.5);
  expect(healthFitness(NaN)).toBe(0);
});

test('proportional split with floor', () =>
  expect(reallocate([t('a', 0.5), t('b', 0.25), t('c', -0.2)], 1000).allocations).toEqual({ a: 617, b: 333, c: 50 }));

test('all non-positive: equal split, remainder to the best', () => {
  const r = reallocate([t('a', -0.1), t('b', -0.2), t('c', -0.25)], 1000);
  expect(r.allocations).toEqual({ a: 334, b: 333, c: 333 });
  expect(r.reproduce).toBeNull();
});

test('single team gets the whole budget', () => expect(reallocate([t('a', 0.3)], 1000).allocations).toEqual({ a: 1000 }));
test('single losing team still gets the whole budget', () => expect(reallocate([t('a', -0.1)], 1000).allocations).toEqual({ a: 1000 }));

test('second consecutive strike prunes and redistributes', () => {
  const r = reallocate([t('a', 0.5), t('b', 0.5), t('c', -0.4, 1)], 1000);
  expect(r.prune).toEqual(['c']);
  expect(r.allocations.c).toBe(0);
  expect(sum(r.allocations)).toBe(1000);
});

test('first strike only warns; a recovery clears strikes', () => {
  expect(reallocate([t('a', 0.5), t('c', -0.4, 0)], 1000).strikes).toEqual({ a: 0, c: 1 });
  expect(reallocate([t('a', 0.5), t('c', 0.1, 1)], 1000).strikes).toEqual({ a: 0, c: 0 });
});

test('paused team gets 0, keeps its strikes and is never pruned', () => {
  const r = reallocate([t('a', 0.5), t('p', -0.9, 1, true)], 1000);
  expect(r.allocations).toEqual({ a: 1000, p: 0 });
  expect(r.strikes.p).toBe(1);
  expect(r.prune).toEqual([]);
});

test('reproduce the best positive team only when under maxTeams', () => {
  expect(reallocate([t('a', 0.5), t('b', 0.9)], 1000).reproduce).toBe('b');
  expect(reallocate([t('a', 0.5), t('b', 0.9), t('c', 0.1), t('d', 0.2)], 1000).reproduce).toBeNull();
  expect(reallocate([t('a', -0.1), t('b', 0)], 1000).reproduce).toBeNull();
});

test('budget smaller than floor x teams never over-allocates', () => {
  const r = reallocate([t('a', 0.5), t('b', 0.2), t('c', 0.1)], 100);
  expect(sum(r.allocations)).toBe(100);
});

test('no live teams: nothing allocated', () => {
  expect(reallocate([], 1000)).toEqual({ allocations: {}, prune: [], reproduce: null, strikes: {} });
  expect(reallocate([t('p', 0, 0, true)], 1000).allocations).toEqual({ p: 0 });
});

test('never exceeds budget, always integers, never NaN (1000 seeded cases)', () => {
  const rng = mulberry32(7);
  for (let i = 0; i < 1000; i++) {
    const n = 1 + Math.floor(rng() * 6);
    const teams = Array.from({ length: n }, (_, k) => t('t' + k, rng() < 0.1 ? NaN : rng() * 2 - 1, Math.floor(rng() * 3), rng() < 0.2));
    const budget = Math.floor(rng() * 2000);
    const r = reallocate(teams, budget);
    for (const v of Object.values(r.allocations)) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    const anyLive = Object.entries(r.allocations).some(([k]) => !teams.find((x) => x.team === k)!.paused && !r.prune.includes(k));
    expect(sum(r.allocations)).toBe(anyLive ? budget : 0);
  }
});

test('mutate is deterministic with seed 42 and stays in bounds', () => {
  const g = { aggression: 0.5, patience: 10 };
  const a = mutate(g, { aggression: [0, 0.55] }, mulberry32(42));
  const b = mutate(g, { aggression: [0, 0.55] }, mulberry32(42));
  expect(a).toEqual(b);
  expect(a.aggression).toBeLessThanOrEqual(0.55);
  expect(a.patience).toBeGreaterThanOrEqual(8);
  expect(a.patience).toBeLessThanOrEqual(12);
  expect(mutate(g, {}, mulberry32(43))).not.toEqual(a);
});
