import { expect, test } from 'vitest';
import { rebalanceTrade } from '../src/market/amm';
import { Keeper, type KeeperChains } from '../src/market/keeper';
import { fetchPrices } from '../src/market/prices';

const swapBase = (x: number, y: number, side: 'buy-base' | 'sell-base', amountIn: number, fee: number) => {
  const k = x * y;
  const inNet = amountIn * (1 - fee);
  return side === 'buy-base' ? { x: k / (y + inNet), y: y + inNet } : { x: x + inNet, y: k / (x + inNet) };
};

test('rebalance moves a constant-product pool to the target price (up)', () => {
  const pool = { base: 100, quote: 300_000 }; // price 3000
  const t = rebalanceTrade(pool.quote / pool.base, 3300, pool, 0.003, 0.01)!;
  expect(t.side).toBe('buy-base');
  const after = swapBase(pool.base, pool.quote, t.side, t.amountIn, 0.01);
  expect(after.y / after.x).toBeCloseTo(3300, 0);
});

test('rebalance moves the pool down by selling base', () => {
  const pool = { base: 100, quote: 300_000 };
  const t = rebalanceTrade(3000, 1531.65, pool, 0.003, 0.01)!;
  expect(t.side).toBe('sell-base');
  const after = swapBase(pool.base, pool.quote, t.side, t.amountIn, 0.01);
  expect(after.y / after.x).toBeCloseTo(1531.65, 0);
});

test('within tolerance there is nothing to do', () =>
  expect(rebalanceTrade(3000, 3005, { base: 100, quote: 300_000 }, 0.003, 0.01)).toBeNull());

test('a price feed failure skips the round without posting or trading', async () => {
  const calls: string[] = [];
  const chains: KeeperChains = {
    postOracle: async (chain, asset) => { calls.push(`post:${chain}:${asset}`); },
    pools: [{ name: 'p', asset: 'ETH', read: async () => ({ price: 3000, base: 1, quote: 3000, fee: 0.01 }), trade: async () => { calls.push('trade'); return 'tx'; } }],
  };
  const k = new Keeper(chains, async () => { throw new Error('429'); });
  expect(await k.round()).toEqual({ posted: false, trades: 0 });
  expect(calls).toEqual([]);
});

test('a round posts every oracle and rebalances pools that drifted', async () => {
  const calls: string[] = [];
  const chains: KeeperChains = {
    postOracle: async (chain, asset, price) => { calls.push(`post:${chain}:${asset}:${price}`); },
    pools: [
      { name: 'eth', asset: 'ETH', read: async () => ({ price: 2991, base: 100, quote: 299_100, fee: 0.01 }), trade: async (side) => { calls.push(`trade:eth:${side}`); return 'tx'; } },
      { name: 'hbar', asset: 'HBAR', read: async () => ({ price: 0.0466, base: 300, quote: 13.98, fee: 0.003 }), trade: async () => { calls.push('trade:hbar'); return 'tx'; } },
    ],
  };
  const k = new Keeper(chains, async () => ({ ETH: 1531.65, HBAR: 0.04656, ts: 1 }), ['sepolia', 'hedera']);
  expect(await k.round()).toEqual({ posted: true, trades: 1 });
  expect(calls).toContain('post:sepolia:ETH:1531.65');
  expect(calls).toContain('post:hedera:HBAR:0.04656');
  expect(calls).toContain('trade:eth:sell-base');
  expect(calls).not.toContain('trade:hbar');
});

test('fetchPrices parses CoinGecko and rejects junk', async () => {
  const ok = (async () => new Response(JSON.stringify({ ethereum: { usd: 1531.65 }, 'hedera-hashgraph': { usd: 0.0465 } }))) as unknown as typeof fetch;
  const p = await fetchPrices(ok);
  expect(p.ETH).toBe(1531.65);
  expect(p.HBAR).toBe(0.0465);
  const bad = (async () => new Response(JSON.stringify({ ethereum: {} }))) as unknown as typeof fetch;
  await expect(fetchPrices(bad)).rejects.toThrow();
});
