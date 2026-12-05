import { expect, test } from 'vitest';
import { makeVenue, type ChainIO } from '../src/evm/venues';

const e18 = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
function io(over: Partial<ChainIO> = {}): ChainIO {
  return {
    now: () => 10_000,
    oracle: async (a) => ({ price1e8: a === 'ETH' ? 1500_00000000n : 5_000_000n, updatedAt: 9_900n }),
    nativeWei: async () => 0n,
    usd: async () => 0n,
    eth: async () => 0n,
    allowance: async () => 0n,
    perpEquity: async () => 0n,
    write: {} as ChainIO['write'],
    ...over,
  };
}

test('hedera valuation counts HBAR above the gas reserve, tUSD, undrawn allowance and perp equity', async () => {
  const v = makeVenue('hedera', io({
    nativeWei: async () => 7n * 10n ** 18n, // 7 HBAR through the relay = weibars
    usd: async () => e18(10),
    allowance: async () => e18(5),
    perpEquity: async (_a, asset) => (asset === 'ETH' ? e18(2.5) : -e18(1)), // a losing position counts as 0
  }));
  const r = await v.value('0x0000000000000000000000000000000000000001');
  expect(r.usd).toBeCloseTo((7 - 2) * 0.05 + 10 + 5 + 2.5, 9);
  expect(r.parts.hbar).toBeCloseTo(0.25, 9);
});

test('valuation of an empty account is 0, never NaN or negative', async () => {
  const v = makeVenue('hedera', io({ nativeWei: async () => 10n ** 17n }));
  expect((await v.value('0x0000000000000000000000000000000000000002')).usd).toBe(0);
  const s = makeVenue('sepolia', io());
  expect((await s.value('0x0000000000000000000000000000000000000002')).usd).toBe(0);
});

test('sepolia valuation is tUSD + tETH at the oracle price + undrawn allowance', async () => {
  const s = makeVenue('sepolia', io({ usd: async () => e18(100), eth: async () => e18(0.5), allowance: async () => e18(20) }));
  expect((await s.value('0x0000000000000000000000000000000000000003')).usd).toBeCloseTo(100 + 750 + 20, 9);
});

test('a stale or missing oracle price is flagged', async () => {
  expect(await makeVenue('hedera', io()).price('ETH')).toEqual({ price: 1500, stale: false });
  const old = makeVenue('hedera', io({ oracle: async () => ({ price1e8: 1500_00000000n, updatedAt: 9_000n }) }));
  expect((await old.price('ETH')).stale).toBe(true);
  const none = makeVenue('hedera', io({ oracle: async () => ({ price1e8: 0n, updatedAt: 0n }) }));
  expect((await none.price('ETH')).stale).toBe(true);
});

test('sepolia venue refuses perps', async () => {
  const s = makeVenue('sepolia', io());
  await expect(s.perpOpen({ key: '01', address: '0x01' }, 'ETH', true, 10, 2)).rejects.toThrow(/no perps on sepolia/);
});

test('bestAsk returns the cheapest open, unexpired tETH-for-tUSD order at or below the limit', async () => {
  const tok = '0x00000000000000000000000000000000000000aa' as const;
  const usd = '0x00000000000000000000000000000000000000bb' as const;
  const other = '0x00000000000000000000000000000000000000cc' as const;
  const o = (id: bigint, price: number, over: object = {}) => ({ id, sell: tok, buy: usd, remaining: 2n * 10n ** 18n, price1e18: BigInt(price) * 10n ** 18n, expiry: 20_000n, open: true, ...over });
  const s = makeVenue('sepolia', io({
    boardTokens: { asset: tok, usd },
    boardOrders: async () => [o(1n, 1500), o(2n, 1400), o(3n, 1300, { open: false }), o(4n, 1200, { expiry: 5n }), o(5n, 1100, { buy: other }), o(6n, 1450, { remaining: 0n })],
    write: { boardFill: async () => 'tx' } as unknown as ChainIO['write'],
  }));
  expect(await s.bestAsk!(1600)).toEqual({ id: 2n, priceUsd: 1400, remainingAsset: 2 });
  expect(await s.bestAsk!(1399)).toBeNull();
});

test('depthUsd reports the quote-side liquidity so traders can cap trade size', async () => {
  const s = makeVenue('hedera', io({ poolDepth: async () => 13n * 10n ** 18n }));
  expect(await s.depthUsd!()).toBe(13);
  expect(makeVenue('hedera', io()).depthUsd).toBeUndefined();
});
