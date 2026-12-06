import { rebalanceTrade } from './amm';
import { fetchPrices, type Prices } from './prices';

export type Chain = 'sepolia' | 'hedera';
export type Asset = 'ETH' | 'HBAR';

export interface PoolPort {
  name: string;
  asset: Asset;
  /** The chain the pool trades on: it shares that chain's lane with its oracle post (one wallet, one tx at a time). */
  chain?: Chain;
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

  /** Lanes (a chain, or a pool with no chain) whose work from an earlier round has not finished yet. */
  private busy = new Set<string>();

  /**
   * One round. Each chain is a lane: its oracle posts, then its pools, in order (one wallet sends them). The lanes run
   * side by side and are independent: a chain whose send fails or hangs (no gas, a stuck nonce, a rate limit) is
   * logged and skipped by later rounds until it finishes, and never holds back the other chain's prices.
   */
  async round(): Promise<{ posted: boolean; trades: number }> {
    let prices: Prices;
    try {
      prices = await this.fetcher();
    } catch {
      return { posted: false, trades: 0 };
    }
    this.last = prices;
    const lanes = new Map<string, { chain?: Chain; pools: PoolPort[] }>();
    for (const chain of this.oracleChains) lanes.set(chain, { chain, pools: [] });
    for (const pool of this.chains.pools) {
      const key = pool.chain ?? `pool:${pool.name}`;
      if (!lanes.has(key)) lanes.set(key, { pools: [] });
      lanes.get(key)!.pools.push(pool);
    }
    let posted = 0;
    let trades = 0;
    const run = async (key: string, lane: { chain?: Chain; pools: PoolPort[] }) => {
      if (this.busy.has(key)) {
        console.error(`[keeper] ${key}: the previous round is still sending; skipped`);
        return;
      }
      this.busy.add(key);
      try {
        if (lane.chain && this.oracleChains.includes(lane.chain)) {
          for (const asset of ORACLE_ASSETS[lane.chain]) await this.chains.postOracle(lane.chain, asset, prices[asset]);
          posted++;
        }
        for (const pool of lane.pools) {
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
      } catch (e) {
        console.error(`[keeper] ${key} oracle:`, String(e).slice(0, 160));
      } finally {
        this.busy.delete(key);
      }
    };
    await Promise.all([...lanes].map(([key, lane]) => run(key, lane)));
    return { posted: posted > 0, trades };
  }
}
