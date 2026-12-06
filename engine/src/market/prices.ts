export interface Prices {
  ETH: number;
  HBAR: number;
  ts: number;
}

const positive = (x: unknown): number | undefined => {
  const n = typeof x === 'string' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
};

async function getJson(fetchImpl: typeof fetch, url: string): Promise<any> {
  const r = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

/** Keyless price sources, tried in order. Each returns both prices or throws. */
const SOURCES: { name: string; get: (f: typeof fetch) => Promise<{ ETH?: number; HBAR?: number }> }[] = [
  {
    name: 'coingecko',
    get: async (f) => {
      const j = await getJson(f, 'https://api.coingecko.com/api/v3/simple/price?ids=ethereum,hedera-hashgraph&vs_currencies=usd');
      return { ETH: positive(j?.ethereum?.usd), HBAR: positive(j?.['hedera-hashgraph']?.usd) };
    },
  },
  {
    name: 'coinbase',
    get: async (f) => {
      const [e, h] = await Promise.all([getJson(f, 'https://api.coinbase.com/v2/prices/ETH-USD/spot'), getJson(f, 'https://api.coinbase.com/v2/prices/HBAR-USD/spot')]);
      return { ETH: positive(e?.data?.amount), HBAR: positive(h?.data?.amount) };
    },
  },
  {
    name: 'kraken',
    get: async (f) => {
      const j = await getJson(f, 'https://api.kraken.com/0/public/Ticker?pair=ETHUSD,HBARUSD');
      const r = j?.result ?? {};
      const last = (keys: string[]) => positive(keys.map((k) => r[k]?.c?.[0]).find((v) => v != null));
      return { ETH: last(['XETHZUSD', 'ETHUSD']), HBAR: last(['HBARUSD', 'XHBARZUSD']) };
    },
  },
];

/**
 * Real market prices in USD, no API key: CoinGecko, then Coinbase, then Kraken. A source that fails (CoinGecko rate
 * limits shared server IPs) or returns a missing or non-positive price is skipped. Throws, naming each source's error,
 * only when all of them fail.
 */
export async function fetchPrices(fetchImpl: typeof fetch = fetch): Promise<Prices> {
  const errors: string[] = [];
  for (const src of SOURCES) {
    try {
      const { ETH, HBAR } = await src.get(fetchImpl);
      if (ETH && HBAR) return { ETH, HBAR, ts: Math.floor(Date.now() / 1000) };
      errors.push(`${src.name}: bad response`);
    } catch (e) {
      errors.push(`${src.name}: ${String((e as Error)?.message ?? e).slice(0, 80)}`);
    }
  }
  throw new Error(`prices: ${errors.join('; ')}`);
}

const CG: Record<'ETH' | 'HBAR', string> = { ETH: 'ethereum', HBAR: 'hedera-hashgraph' };
const ctxCache = new Map<string, { at: number; v: { price: number; change24h: number } }>();

/** Price and 24 h change for one asset, cached for 5 minutes so many researchers share one call. */
export async function marketContext(asset: 'ETH' | 'HBAR', fetchImpl: typeof fetch = fetch): Promise<{ price: number; change24h: number }> {
  const hit = ctxCache.get(asset);
  if (hit && Date.now() - hit.at < 300_000) return hit.v;
  const id = CG[asset];
  const r = await fetchImpl(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_24hr_change=true`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`context ${r.status}`);
  const j = (await r.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
  const price = j[id]?.usd, change = j[id]?.usd_24h_change;
  if (!(typeof price === 'number' && price > 0 && typeof change === 'number')) throw new Error('context: bad response');
  const v = { price, change24h: Math.round(change * 100) / 100 };
  ctxCache.set(asset, { at: Date.now(), v });
  return v;
}
