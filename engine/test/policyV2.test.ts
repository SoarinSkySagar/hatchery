import { expect, test } from 'vitest';
import { exposure, stopCheck } from '../src/policy/cppi';
import { mulberry32 } from '../src/policy/mutate';
import { brier, clampRep, forecastRep, traderRep } from '../src/policy/reputation';
import { splitByReputation } from '../src/policy/split';
import type { RiskState } from '../src/tree/types';

const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

test('split: proportional to reputation after the floor', () =>
  expect(splitByReputation([{ id: 'a', rep: 3 }, { id: 'b', rep: 1 }], 100, 10)).toEqual({ a: 70, b: 30 }));

test('split: amount below floor x n is shared without overshooting', () => {
  const r = splitByReputation([{ id: 'a', rep: 1 }, { id: 'b', rep: 1 }, { id: 'c', rep: 1 }], 20, 10);
  expect(sum(r)).toBe(20);
});

test('split: no children gives nothing; one child gets everything', () => {
  expect(splitByReputation([], 100, 10)).toEqual({});
  expect(splitByReputation([{ id: 'a', rep: 0.05 }], 77.9, 10)).toEqual({ a: 77 });
});

test('split property: 1000 seeded cases are whole numbers, never negative, sum to the amount', () => {
  const rng = mulberry32(11);
  for (let i = 0; i < 1000; i++) {
    const n = 1 + Math.floor(rng() * 7);
    const kids = Array.from({ length: n }, (_, k) => ({ id: `k${k}`, rep: rng() < 0.2 ? 0.05 : rng() * 20 }));
    const amount = Math.floor(rng() * 5000);
    const r = splitByReputation(kids, amount, Math.floor(rng() * 100));
    for (const v of Object.values(r)) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(sum(r)).toBe(amount);
  }
});

test('brier: confident and right is 0, confident and wrong is 1, a coin flip is 0.25', () => {
  expect(brier(1, 1, true)).toBe(0);
  expect(brier(1, 1, false)).toBe(1);
  expect(brier(-1, 1, false)).toBe(0);
  expect(brier(1, 0, true)).toBeCloseTo(0.25);
});

test('reputation: gains raise it, losses lower it, always clamped', () => {
  expect(traderRep(1, 0.1)).toBeGreaterThan(1);
  expect(traderRep(1, -0.1)).toBeLessThan(1);
  expect(traderRep(19, 5)).toBe(20);
  expect(traderRep(0.06, -5)).toBe(0.05);
  expect(forecastRep(1, 0)).toBeGreaterThan(1); // better than a coin flip
  expect(forecastRep(1, 1)).toBeLessThan(1);
  expect(clampRep(NaN)).toBe(0.05);
});

const R: RiskState = { V0: 100, s: 0.2, mBase: 1, mLoss: 0.5, mRisk: 3, k: 0.5 };

test('exposure at the original capital is mBase x cushion', () => expect(exposure(R, 100, 1)).toBe(20));
test('exposure in a loss uses the smaller multiplier', () => expect(exposure(R, 90, 1)).toBe(5));
test('exposure in profit risks only part of the profit with the big multiplier', () =>
  expect(exposure(R, 150, 1)).toBe(20 + 3 * 0.5 * 50));
test('exposure scales with the tree risk factor and is never negative', () => {
  expect(exposure(R, 150, 0.5)).toBe((20 + 75) * 0.5);
  expect(exposure(R, 70, 1)).toBe(0);
});

test('stop-loss at the floor; take-profit only when set', () => {
  expect(stopCheck(R, 80)).toBe('stop');
  expect(stopCheck(R, 81)).toBeNull();
  expect(stopCheck(R, 500)).toBeNull();
  expect(stopCheck({ ...R, t: 0.5 }, 150)).toBe('take-profit');
  expect(stopCheck({ ...R, t: 0.5 }, 149)).toBeNull();
});

test('a trader that was never funded (baseline 0) is neither stopped nor taking profit', () => {
  expect(stopCheck({ ...R, V0: 0 }, 0)).toBeNull();
  expect(stopCheck({ ...R, V0: 0, t: 0.5 }, 0)).toBeNull();
});
