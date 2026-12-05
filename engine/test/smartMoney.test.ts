import { expect, test } from 'vitest';
import { makeSmartMoney, pickCandidates, smartReading, type HoldingRead } from '../src/research/smartMoney';

const row = (address: string, o: { value?: number; weekRoi?: number; weekPnl?: number; weekVlm?: number; monthPnl?: number } = {}) => ({
  ethAddress: address,
  accountValue: String(o.value ?? 500_000),
  windowPerformances: [
    ['day', { pnl: '0', roi: '0', vlm: '0' }],
    ['week', { pnl: String(o.weekPnl ?? 50_000), roi: String(o.weekRoi ?? 0.2), vlm: String(o.weekVlm ?? 1_000_000) }],
    ['month', { pnl: String(o.monthPnl ?? 80_000), roi: '0.3', vlm: '0' }],
    ['allTime', { pnl: '0', roi: '0', vlm: '0' }],
  ],
});

test('candidates exclude market makers, losing months, absurd returns and small accounts, best weekly return first', () => {
  const c = pickCandidates([
    row('0xgood', { weekRoi: 0.3 }),
    row('0xbetter', { weekRoi: 0.6 }),
    row('0xmm', { weekVlm: 500_000 * 1000 }),
    row('0xloser', { monthPnl: -1 }),
    row('0xdeposit', { weekRoi: 132 }),
    row('0xsmall', { value: 50_000 }),
    row('0xtiny-pnl', { weekPnl: 5_000 }),
  ]);
  expect(c.map((a) => a.address)).toEqual(['0xbetter', '0xgood']);
});

test('at most 200 candidates', () => {
  expect(pickCandidates(Array.from({ length: 250 }, (_, i) => row(`0x${i}`, { weekRoi: 0.1 + i / 1000 })))).toHaveLength(200);
});

const h = (size: number, weekRoi = 0.5, buyUsd = 0, sellUsd = 0): HoldingRead => ({ address: `0x${Math.random()}`, weekRoi, size, buyUsd, sellUsd });

test('all long: up, confidence capped at 0.9 and scaled by how many accounts agree', () => {
  expect(smartReading([h(1), h(2), h(3), h(4), h(5)])).toMatchObject({ direction: 1, confidence: 0.7, n: 5 }); // net 0.7 (no fills)
  expect(smartReading([h(1), h(2)])!.confidence).toBeCloseTo(0.7 * 2 / 5, 6);
  expect(smartReading([h(1, 1, 10, 0), h(1, 1, 10, 0), h(1, 1, 10, 0), h(1, 1, 10, 0), h(1, 1, 10, 0)])!.confidence).toBe(0.9); // net 1 -> 0.9
});

test('mixed holders follow the weighted net, weighted by weekly return', () => {
  const r = smartReading([h(1, 1), h(-1, 0.2), h(-1, 0.2)])!;
  expect(r.direction).toBe(1); // 1 x 0.7 - 0.4 x 0.7 > 0
  expect(r.net).toBeCloseTo((0.7 - 0.14 - 0.14) / 1.4, 6);
});

test('fills move the reading', () => {
  const r = smartReading([h(1, 1, 0, 100), h(1, 1, 0, 100)])!; // long but selling: 0.7 - 0.3
  expect(r.net).toBeCloseTo(0.4, 6);
});

test('one holder or a near-zero net is no reading', () => {
  expect(smartReading([h(1)])).toBeNull();
  expect(smartReading([h(1), h(-1)])).toBeNull();
});

const fakeFetch = (calls: string[], opts: { fail?: boolean } = {}) =>
  (async (url: string, init?: { body?: string }) => {
    if (opts.fail) throw new Error('down');
    if (url.includes('stats-data')) {
      calls.push('leaderboard');
      return new Response(JSON.stringify({ leaderboardRows: [row('0xa', { weekRoi: 0.9 }), row('0xb', { weekRoi: 0.5 }), row('0xc', { weekRoi: 0.3 })] }));
    }
    const b = JSON.parse(init!.body!);
    calls.push(`${b.type}:${b.user}`);
    if (b.type === 'clearinghouseState') {
      const pos: Record<string, { coin: string; szi: string }[]> = { '0xa': [{ coin: 'ETH', szi: '2.5' }], '0xb': [{ coin: 'HBAR', szi: '-1000' }], '0xc': [{ coin: 'ETH', szi: '-1' }] };
      return new Response(JSON.stringify({ assetPositions: (pos[b.user] ?? []).map((position) => ({ position })) }));
    }
    return new Response(JSON.stringify([{ coin: 'ETH', px: '1000', sz: '1', side: 'B' }, { coin: 'BTC', px: '1', sz: '1', side: 'A' }]));
  }) as unknown as typeof fetch;

test('holdings: only accounts holding the coin, best return first, fills read only for them', async () => {
  const calls: string[] = [];
  const sm = makeSmartMoney(fakeFetch(calls));
  const eth = await sm.holdings('ETH');
  expect(eth.map((x) => [x.address, x.size, x.buyUsd, x.sellUsd])).toEqual([['0xa', 2.5, 1000, 0], ['0xc', -1, 1000, 0]]);
  expect(calls.filter((c) => c.startsWith('userFillsByTime')).sort()).toEqual(['userFillsByTime:0xa', 'userFillsByTime:0xc']);
});

test('the leaderboard and positions are cached', async () => {
  const calls: string[] = [];
  let now = 0;
  const sm = makeSmartMoney(fakeFetch(calls), () => now);
  await sm.holdings('ETH');
  await sm.holdings('HBAR');
  expect(calls.filter((c) => c === 'leaderboard')).toHaveLength(1);
  expect(calls.filter((c) => c.startsWith('clearinghouseState'))).toHaveLength(3);
  now = 16 * 60_000; // positions expire after 15 min, the leaderboard after 6 h
  await sm.holdings('ETH');
  expect(calls.filter((c) => c === 'leaderboard')).toHaveLength(1);
  expect(calls.filter((c) => c.startsWith('clearinghouseState'))).toHaveLength(6);
});

test('a source that is down gives no holdings instead of throwing', async () => {
  expect(await makeSmartMoney(fakeFetch([], { fail: true })).holdings('ETH')).toEqual([]);
});

test('concurrent readers share one download of the leaderboard and one round of positions', async () => {
  const calls: string[] = [];
  const sm = makeSmartMoney(fakeFetch(calls));
  await Promise.all([sm.holdings('ETH'), sm.holdings('ETH'), sm.holdings('HBAR')]);
  expect(calls.filter((c) => c === 'leaderboard')).toHaveLength(1);
  expect(calls.filter((c) => c.startsWith('clearinghouseState'))).toHaveLength(3);
});

test('an empty leaderboard is not kept for 6 hours', async () => {
  const calls: string[] = [];
  let empty = true;
  const f = (async (url: string, init?: { body?: string }) => (url.includes('stats-data') && empty ? (calls.push('leaderboard'), new Response('{}')) : fakeFetch(calls)(url, init as never))) as unknown as typeof fetch;
  const sm = makeSmartMoney(f);
  expect(await sm.holdings('ETH')).toEqual([]);
  empty = false;
  expect((await sm.holdings('ETH')).length).toBeGreaterThan(0);
});

test('a failed fills read (HTTP 429) is not cached as no fills', async () => {
  const calls: string[] = [];
  let limited = true;
  const base = fakeFetch(calls);
  const f = (async (url: string, init?: { body?: string }) => (init?.body?.includes('userFillsByTime') && limited ? new Response('{"error":"rate limited"}', { status: 429 }) : base(url, init as never))) as unknown as typeof fetch;
  const sm = makeSmartMoney(f);
  expect((await sm.holdings('ETH'))[0]!.buyUsd).toBe(0);
  limited = false;
  expect((await sm.holdings('ETH'))[0]!.buyUsd).toBe(1000);
});

test('a slow positions refresh stops at its deadline instead of running for minutes', async () => {
  const calls: string[] = [];
  let t = 0;
  const many = Array.from({ length: 50 }, (_, i) => row(`0x${i}`, { weekRoi: 0.1 + i / 100 }));
  const f = (async (url: string, init?: { body?: string }) => {
    if (url.includes('stats-data')) return new Response(JSON.stringify({ leaderboardRows: many }));
    calls.push(JSON.parse(init!.body!).type);
    t += 30_000; // every positions call takes 30 s
    return new Response(JSON.stringify({ assetPositions: [] }));
  }) as unknown as typeof fetch;
  await makeSmartMoney(f, () => t).holdings('ETH');
  expect(calls.filter((c) => c === 'clearinghouseState').length).toBeLessThan(50);
});

test('a shipped candidate list replaces the leaderboard download (the demo profile, to stay small)', async () => {
  const calls: string[] = [];
  const sm = makeSmartMoney(fakeFetch(calls), Date.now, { candidates: [{ address: '0xa', accountValue: 1e6, weekRoi: 0.9 }, { address: '0xc', accountValue: 1e6, weekRoi: 0.3 }] });
  const eth = await sm.holdings('ETH');
  expect(calls).not.toContain('leaderboard');
  expect(eth.map((h) => h.address)).toEqual(['0xa', '0xc']);
});
