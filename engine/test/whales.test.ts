import { expect, test } from 'vitest';
import { BTC_WATCHLIST, makeWhales } from '../src/research/whales';

const NOW = 1_800_000_000_000;
const rss = (titles: string[]) => `<rss><channel>${titles.map((t, i) => `<item><title>${t}</title><link>https://n/${i}</link></item>`).join('')}</channel></rss>`;

function fake(calls: string[], o: { movedBtc?: string; hbarNow?: number; hbarThen?: number; fail?: string } = {}) {
  return (async (url: string) => {
    calls.push(url);
    if (o.fail && url.includes(o.fail)) throw new Error('down');
    if (url.includes('news.google.com')) return new Response(rss(url.includes('dormant') ? ['Dormant bitcoin whale wakes'] : ['Whale buys 1M', 'Whale sells 2M', 'Third whale']));
    if (url.includes('mempool.space')) {
      const a = url.split('/address/')[1]!.split('/')[0]!;
      const spend = a === o.movedBtc ? [{ vin: [{ prevout: { scriptpubkey_address: a } }], status: { confirmed: true, block_time: NOW / 1000 - 3600 } }] : [];
      const incoming = [{ vin: [{ prevout: { scriptpubkey_address: 'someone' } }], status: { confirmed: true, block_time: NOW / 1000 - 100 } }];
      return new Response(JSON.stringify([...spend, ...incoming]));
    }
    if (url.includes('mirrornode') && url.includes('account.balance')) return new Response(JSON.stringify({ balances: [{ account: '0.0.777', balance: (o.hbarNow ?? 60e6) * 1e8 }] }));
    if (url.includes('mirrornode') && url.includes('account.id')) return new Response(JSON.stringify({ balances: [{ account: '0.0.777', balance: (o.hbarThen ?? 60e6) * 1e8 }] }));
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
}

test('whale headlines come from news searches for the asset and for dormant bitcoin whales', async () => {
  const calls: string[] = [];
  const items = await makeWhales(fake(calls), () => NOW).items('ETH');
  expect(items.map((i) => i.title)).toEqual(expect.arrayContaining(['Whale buys 1M', 'Dormant bitcoin whale wakes']));
  expect(calls.some((c) => c.includes('ethereum%20whale'))).toBe(true);
  expect(calls.some((c) => c.includes('dormant%20bitcoin%20whale'))).toBe(true);
});

test('a dormant BTC wallet that spent in the last 24 h is an item; wallets that only received are not', async () => {
  const a = BTC_WATCHLIST[0]!.address;
  const moved = await makeWhales(fake([], { movedBtc: a }), () => NOW).items('ETH');
  expect(moved.filter((i) => i.title.startsWith('Dormant BTC whale'))).toHaveLength(1);
  expect(moved[0]!.title).toContain(a.slice(0, 8));
  const quiet = await makeWhales(fake([]), () => NOW).items('ETH');
  expect(quiet.filter((i) => i.title.startsWith('Dormant BTC whale'))).toHaveLength(0);
});

test('HBAR desks see a large holder that moved 5M HBAR or more in 24 h; ETH desks never read Hedera', async () => {
  const calls: string[] = [];
  const items = await makeWhales(fake(calls, { hbarNow: 60e6, hbarThen: 72e6 }), () => NOW).items('HBAR');
  expect(items.some((i) => i.title.includes('0.0.777') && i.title.includes('-12.0M HBAR'))).toBe(true);
  const small = await makeWhales(fake([], { hbarNow: 60e6, hbarThen: 62e6 }), () => NOW).items('HBAR');
  expect(small.some((i) => i.title.includes('0.0.777'))).toBe(false);
  const ethCalls: string[] = [];
  await makeWhales(fake(ethCalls), () => NOW).items('ETH');
  expect(ethCalls.some((c) => c.includes('mirrornode'))).toBe(false);
});

test('at most 6 whale items, on-chain moves first', async () => {
  const items = await makeWhales(fake([], { movedBtc: BTC_WATCHLIST[0]!.address, hbarThen: 80e6 }), () => NOW).items('HBAR');
  expect(items.length).toBeLessThanOrEqual(6);
  expect(items[0]!.title.startsWith('Dormant BTC whale') || items[0]!.title.startsWith('Large HBAR holder')).toBe(true);
});

test('whale items are cached for 15 minutes', async () => {
  const calls: string[] = [];
  let now = NOW;
  const w = makeWhales(fake(calls), () => now);
  await w.items('ETH');
  const n = calls.length;
  await w.items('ETH');
  expect(calls.length).toBe(n);
  now += 16 * 60_000;
  await w.items('ETH');
  expect(calls.length).toBeGreaterThan(n);
});

test('a failing source is skipped', async () => {
  const items = await makeWhales(fake([], { fail: 'mempool.space' }), () => NOW).items('ETH');
  expect(items.length).toBeGreaterThan(0); // headlines still there
});

test('HBAR holders are the largest by balance, not the newest accounts', async () => {
  const calls: string[] = [];
  const accounts = Array.from({ length: 30 }, (_, i) => ({ account: `0.0.${1000 + i}`, balance: (50e6 + i * 1e6) * 1e8 }));
  const f = (async (url: string) => {
    if (url.includes('account.balance')) { calls.push('list'); return new Response(JSON.stringify({ balances: [...accounts].reverse() })); }
    if (url.includes('account.id')) { calls.push(url.split('account.id=')[1]!.split('&')[0]!); return new Response(JSON.stringify({ balances: [{ balance: 1 }] })); }
    if (url.includes('news.google.com')) return new Response('<rss></rss>');
    return new Response('[]');
  }) as unknown as typeof fetch;
  await makeWhales(f, () => NOW).items('HBAR');
  const looked = calls.filter((c) => c.startsWith('0.0.'));
  expect(looked).toHaveLength(25);
  expect(looked).not.toContain('0.0.1000'); // the five smallest are left out
  expect(looked).toContain('0.0.1029');
});

test('concurrent readers share one whale refresh', async () => {
  const calls: string[] = [];
  const w = makeWhales(fake(calls), () => NOW);
  await Promise.all([w.items('ETH'), w.items('ETH')]);
  expect(calls.filter((c) => c.includes('news.google.com'))).toHaveLength(2); // one refresh: two searches
});
