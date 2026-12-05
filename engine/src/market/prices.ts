export interface Prices {
  ETH: number;
  HBAR: number;
  ts: number;
}

/** Real market prices in USD from CoinGecko (no key). Throws on any missing or non-positive value. */
export async function fetchPrices(fetchImpl: typeof fetch = fetch): Promise<Prices> {
  const r = await fetchImpl('https://api.coingecko.com/api/v3/simple/price?ids=ethereum,hedera-hashgraph&vs_currencies=usd', {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`prices ${r.status}`);
  const j = (await r.json()) as Record<string, { usd?: number }>;
  const ETH = j.ethereum?.usd;
  const HBAR = j['hedera-hashgraph']?.usd;
  if (!(typeof ETH === 'number' && ETH > 0 && typeof HBAR === 'number' && HBAR > 0)) throw new Error('prices: bad response');
  return { ETH, HBAR, ts: Math.floor(Date.now() / 1000) };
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
