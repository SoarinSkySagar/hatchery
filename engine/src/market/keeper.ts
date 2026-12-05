import { rebalanceTrade } from './amm';
import { fetchPrices, type Prices } from './prices';

export type Chain = 'sepolia' | 'hedera';
export type Asset = 'ETH' | 'HBAR';

export interface PoolPort {
  name: string;
  asset: Asset;
  /** price = quote per base; base/quote are (virtual) reserves in whole units; fee as a fraction */
  read(): Promise<{ price: number; base: number; quote: number; fee: number }>;
  trade(side: 'buy-base' | 'sell-base', amountIn: number): Promise<string>;
}

export interface KeeperChains {
  postOracle(chain: Chain, asset: Asset, price: number): Promise<unknown>;
  pools: PoolPort[];
}

/** Which assets each chain's oracle carries. */
const ORACLE_ASSETS: Record<Chain, Asset[]> = { sepolia: ['ETH'], hedera: ['ETH', 'HBAR'] };

/**
 * Keeps the testnet market on the real market: posts real prices to the oracles and trades each pool back toward
 * them. A failed price fetch skips the whole round (contracts then see a stale price and refuse new risk).
 */
export class Keeper {
  last: Prices | null = null;
  constructor(
    private chains: KeeperChains,
    private fetcher: () => Promise<Prices> = () => fetchPrices(),
    private oracleChains: Chain[] = ['sepolia', 'hedera'],
    private tolerance = 0.003,
  ) {}

  async round(): Promise<{ posted: boolean; trades: number }> {
    let prices: Prices;
    try {
      prices = await this.fetcher();
    } catch {
      return { posted: false, trades: 0 };
    }
    this.last = prices;
    for (const chain of this.oracleChains) {
      for (const asset of ORACLE_ASSETS[chain]) await this.chains.postOracle(chain, asset, prices[asset]);
    }
    let trades = 0;
    for (const pool of this.chains.pools) {
      try {
        const s = await pool.read();
        const t = rebalanceTrade(s.price, prices[pool.asset], { base: s.base, quote: s.quote }, this.tolerance, s.fee);
        if (t) {
          await pool.trade(t.side, t.amountIn);
          trades++;
        }
      } catch (e) {
        console.error(`[keeper] ${pool.name}:`, String(e).slice(0, 160));
      }
    }
    return { posted: true, trades };
  }
}
