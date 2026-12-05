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
