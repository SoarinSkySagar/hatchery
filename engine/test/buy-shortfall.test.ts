import { expect, test, vi } from 'vitest';
import { buy, type Situation, type V2Deps } from '../src/traders/common';

// Live bug (ab4): cash 1.5011, buy 1.51; the shortfall was rounded DOWN to 0.00, nothing was drawn, the transfer reverted.
test('buy draws enough to cover a sub-cent shortfall', async () => {
  const draw = vi.fn(async () => 'd');
  const spot = vi.fn(async () => 's');
  const s = { cash: 1.5011, venue: { draw, spot }, ref: {} } as unknown as Situation;
  await buy({} as V2Deps, s, 1.51);
  expect(draw).toHaveBeenCalledWith(s.ref, 0.01);
  expect(spot).toHaveBeenCalledWith(s.ref, 'buy', 1.51);
});

test('buy draws nothing when cash already covers it', async () => {
  const draw = vi.fn(async () => 'd');
  const s = { cash: 2, venue: { draw, spot: vi.fn(async () => 's') }, ref: {} } as unknown as Situation;
  await buy({} as V2Deps, s, 1.51);
  expect(draw).not.toHaveBeenCalled();
});

test('perps margin uses the same round-up shortfall (live bug: cash 8.0345, margin 8.04, drew 0.00)', async () => {
  const { shortfall } = await import('../src/traders/common');
  expect(shortfall(8.04, 8.0345)).toBe(0.01);
  expect(shortfall(6.33, 6.3245)).toBe(0.01);
  expect(shortfall(5, 7)).toBe(0);
  expect(shortfall(10, 4.5)).toBe(5.5);
});
