import { expect, test } from 'vitest';
import { rebalanceTrade } from '../src/market/amm';
import { Keeper, keeperMinutes, type KeeperChains } from '../src/market/keeper';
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

test('a failing Sepolia post does not stop the Hedera prices or the Hedera pool', async () => {
  const calls: string[] = [];
  const chains: KeeperChains = {
    postOracle: async (chain, asset) => {
      if (chain === 'sepolia') throw new Error('gas required exceeds allowance');
      calls.push(`post:${chain}:${asset}`);
    },
    pools: [
      { name: 'eth', asset: 'ETH', chain: 'sepolia', read: async () => ({ price: 2991, base: 100, quote: 299_100, fee: 0.01 }), trade: async () => { calls.push('trade:eth'); return 'tx'; } },
      { name: 'hbar', asset: 'HBAR', chain: 'hedera', read: async () => ({ price: 0.05, base: 300, quote: 15, fee: 0.003 }), trade: async () => { calls.push('trade:hbar'); return 'tx'; } },
    ],
  };
  const k = new Keeper(chains, async () => ({ ETH: 1531.65, HBAR: 0.04656, ts: 1 }), ['sepolia', 'hedera']);
  const r = await k.round();
  expect(r.posted).toBe(true);
  expect(calls).toContain('post:hedera:HBAR');
  expect(calls).toContain('post:hedera:ETH');
  expect(calls).toContain('trade:hbar');
  expect(calls).not.toContain('trade:eth'); // the Sepolia lane stops at its failed post
});

test('a stuck Sepolia lane is skipped by later rounds while Hedera keeps posting', async () => {
  const calls: string[] = [];
  let release!: () => void;
  const stuck = new Promise<void>((r) => { release = r; });
  const chains: KeeperChains = {
    postOracle: async (chain, asset) => {
      calls.push(`post:${chain}:${asset}`);
      if (chain === 'sepolia') await stuck;
    },
    pools: [],
  };
  const k = new Keeper(chains, async () => ({ ETH: 1531.65, HBAR: 0.04656, ts: 1 }), ['sepolia', 'hedera']);
  const first = k.round();
  await new Promise((r) => setTimeout(r, 5));
  await k.round(); // must not wait for the stuck Sepolia send
  expect(calls.filter((c) => c === 'post:sepolia:ETH')).toHaveLength(1);
  expect(calls.filter((c) => c === 'post:hedera:HBAR')).toHaveLength(2);
  release();
  await first;
});

test('a lane stuck longer than the limit is tried again instead of blocking that chain forever', async () => {
  const calls: string[] = [];
  let t = 0;
  const chains: KeeperChains = {
    postOracle: async (chain, asset) => {
      calls.push(`post:${chain}:${asset}`);
      if (chain === 'sepolia' && calls.filter((c) => c.startsWith('post:sepolia')).length === 1) await new Promise(() => {}); // never settles
    },
    pools: [],
  };
  const k = new Keeper(chains, async () => ({ ETH: 1531.65, HBAR: 0.04656, ts: 1 }), ['sepolia', 'hedera'], 0.003, { stuckAfterMs: 300_000, now: () => t });
  void k.round(); // the first Sepolia post hangs
  await new Promise((r) => setTimeout(r, 5));
  t = 180_000;
  await k.round(); // still within the limit: Sepolia skipped
  expect(calls.filter((c) => c === 'post:sepolia:ETH')).toHaveLength(1);
  t = 360_000;
  await k.round(); // past the limit: Sepolia is sent again
  expect(calls.filter((c) => c === 'post:sepolia:ETH')).toHaveLength(2);
  expect(calls.filter((c) => c === 'post:hedera:HBAR')).toHaveLength(3);
});

test('fetchPrices falls back to Coinbase, then Kraken, when CoinGecko fails', async () => {
  const seen: string[] = [];
  const f = (fail: string[]) => (async (url: string) => {
    const host = new URL(url).host;
    seen.push(host);
    if (fail.some((h) => host.includes(h))) return new Response('rate limited', { status: 429 });
    if (host.includes('coinbase')) return new Response(JSON.stringify({ data: { amount: url.includes('HBAR') ? '0.0505' : '1435.88', base: 'X', currency: 'USD' } }));
    if (host.includes('kraken')) return new Response(JSON.stringify({ error: [], result: { XETHZUSD: { c: ['1437.65', '1'] }, HBARUSD: { c: ['0.0506', '1'] } } }));
    return new Response(JSON.stringify({ ethereum: { usd: 1531.65 }, 'hedera-hashgraph': { usd: 0.0465 } }));
  }) as unknown as typeof fetch;
  const viaCoinbase = await fetchPrices(f(['coingecko']));
  expect(viaCoinbase).toMatchObject({ ETH: 1435.88, HBAR: 0.0505 });
  const viaKraken = await fetchPrices(f(['coingecko', 'coinbase']));
  expect(viaKraken).toMatchObject({ ETH: 1437.65, HBAR: 0.0506 });
  await expect(fetchPrices(f(['coingecko', 'coinbase', 'kraken']))).rejects.toThrow(/coingecko.*coinbase.*kraken/s);
});

test('fetchPrices parses CoinGecko and rejects junk', async () => {
  const ok = (async () => new Response(JSON.stringify({ ethereum: { usd: 1531.65 }, 'hedera-hashgraph': { usd: 0.0465 } }))) as unknown as typeof fetch;
  const p = await fetchPrices(ok);
  expect(p.ETH).toBe(1531.65);
  expect(p.HBAR).toBe(0.0465);
  const bad = (async () => new Response(JSON.stringify({ ethereum: {} }))) as unknown as typeof fetch;
  await expect(fetchPrices(bad)).rejects.toThrow();
});

test('the keeper interval is capped so prices never go stale between rounds', () => {
  expect(keeperMinutes(3)).toEqual({ minutes: 3, capped: false });
  expect(keeperMinutes(15)).toEqual({ minutes: 7, capped: true }); // 15 min = the 900 s stale limit: always stale
  expect(keeperMinutes(Number.NaN)).toEqual({ minutes: 3, capped: true });
  expect(keeperMinutes(0)).toEqual({ minutes: 3, capped: true });
});
