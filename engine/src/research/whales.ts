import { item, news, type SourceItem } from './sources';

/**
 * Whale tracking for the news researcher (docs/superpowers/specs/2026-12-06-smart-money-design.md): whale headlines,
 * a watchlist of long-dormant BTC wallets (mempool.space) and, for HBAR desks, the largest HBAR holders (Hedera
 * mainnet mirror node, read only). Items read like headlines and are hashed like them. No keys; cached; a source that
 * fails is skipped.
 */
/** Large BTC wallets that have not spent in years (checked on mempool.space, Dec 2026). */
export const BTC_WATCHLIST: { address: string; btc: number }[] = [
  { address: '1LdRcdxfbSnmCYYNdeYpUnztiYzVfBEQeC', btc: 53_880 },
  { address: '12ib7dApVFvg82TXKycWBNpN8kFyiAN1dr', btc: 31_000 },
  { address: '12tkqA9xSoowkzoERHMWNKsTey55YEBqkv', btc: 28_151 },
  { address: '1PeizMg76Cf96nUQrYg8xuoZWLQozU5zGW', btc: 19_414 },
];
const MEMPOOL = 'https://mempool.space/api';
const MIRROR = 'https://mainnet.mirrornode.hedera.com/api/v1';
const TTL = 15 * 60_000;
const MAX_ITEMS = 6;
const HBAR_WHALE_TINYBARS = 50e6 * 1e8;
const HBAR_MOVE = 5e6;

export function makeWhales(f: typeof fetch = fetch, nowMs: () => number = Date.now) {
  const cache = new Map<string, { at: number; items: SourceItem[] }>();
  const inflight = new Map<string, Promise<SourceItem[]>>();
  const json = async (url: string) => (await f(url, { signal: AbortSignal.timeout(15_000) })).json();
  const safe = async <T>(p: () => Promise<T[]>): Promise<T[]> => { try { return await p(); } catch { return []; } };

  async function dormantBtc(): Promise<SourceItem[]> {
    const out: SourceItem[] = [];
    const since = nowMs() / 1000 - 86_400;
    for (const w of BTC_WATCHLIST) {
      out.push(...(await safe(async () => {
        const txs = (await json(`${MEMPOOL}/address/${w.address}/txs`)) as { vin?: { prevout?: { scriptpubkey_address?: string } }[]; status?: { confirmed?: boolean; block_time?: number } }[];
        const spent = txs.some((t) => t.vin?.some((v) => v.prevout?.scriptpubkey_address === w.address) && (!t.status?.confirmed || (t.status.block_time ?? 0) >= since));
        const it = spent ? item(`Dormant BTC whale ${w.address.slice(0, 8)} (about ${w.btc.toLocaleString('en-US')} BTC) moved coins in the last 24 h`, `https://mempool.space/address/${w.address}`) : null;
        return it ? [it] : [];
      })));
    }
    return out;
  }

  async function hbarHolders(): Promise<SourceItem[]> {
    // the mirror sorts by account id, not balance: read a page and keep the 25 largest
    const page = (await json(`${MIRROR}/balances?account.balance=gte:${HBAR_WHALE_TINYBARS}&limit=100&order=desc`)) as { balances?: { account: string; balance: number }[] };
    const top = { balances: [...(page.balances ?? [])].sort((a, b) => b.balance - a.balance).slice(0, 25) };
    const then = Math.floor(nowMs() / 1000 - 86_400);
    const out: SourceItem[] = [];
    for (const b of top.balances ?? []) {
      out.push(...(await safe(async () => {
        const old = (await json(`${MIRROR}/balances?account.id=${b.account}&timestamp=lte:${then}`)) as { balances?: { balance: number }[] };
        const before = old.balances?.[0]?.balance;
        if (before === undefined) return [];
        const move = (b.balance - before) / 1e8;
        const it = Math.abs(move) >= HBAR_MOVE ? item(`Large HBAR holder ${b.account} moved ${move > 0 ? '+' : '-'}${(Math.abs(move) / 1e6).toFixed(1)}M HBAR in 24 h (now ${(b.balance / 1e8 / 1e6).toFixed(1)}M)`, `https://hashscan.io/mainnet/account/${b.account}`) : null;
        return it ? [it] : [];
      })));
    }
    return out;
  }

  return {
    async items(asset: 'ETH' | 'HBAR'): Promise<SourceItem[]> {
      const c = cache.get(asset);
      if (c && nowMs() - c.at < TTL) return c.items;
      // desks tick together: one refresh per asset in flight, shared
      let p = inflight.get(asset);
      if (!p) {
        p = refresh(asset).finally(() => inflight.delete(asset));
        inflight.set(asset, p);
      }
      return p;
    },
  };

  async function refresh(asset: 'ETH' | 'HBAR'): Promise<SourceItem[]> {
    {
      const onChain = [...(await safe(dormantBtc)), ...(asset === 'HBAR' ? await safe(hbarHolders) : [])];
      const heads = [
        ...(await safe(() => news(`${asset === 'ETH' ? 'ethereum' : 'hbar'} whale`, f))).slice(0, 2),
        ...(await safe(() => news('dormant bitcoin whale', f))).slice(0, 2),
      ];
      const items = [...onChain, ...heads].slice(0, MAX_ITEMS);
      cache.set(asset, { at: nowMs(), items });
      return items;
    }
  }
}
