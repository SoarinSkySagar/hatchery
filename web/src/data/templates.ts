import type { Venue } from './types';

/** A ready-made stack the builder starts from: configuration only, no running team behind it. */
export interface Template {
  label: string;
  job: string;
  venue: Venue;
  score: 'pnl' | 'health';
  limit: number;
  unit: 'HBAR' | 'tUSD';
  maxTrade: number;
  utilityBlock: string;
  traderBlock: string;
  prompt: string;
}

export const TEMPLATES: Template[] = [
  {
    label: 'loan-guardian',
    job: 'Tops up collateral on a lending position before it can be liquidated.',
    venue: 'hedera',
    score: 'health',
    limit: 300,
    unit: 'HBAR',
    maxTrade: 100,
    utilityBlock: 'lend-health',
    traderBlock: 'collateral-topup',
    prompt: 'Keep health factor above 1.3. Top up the smallest amount that gets there.',
  },
  {
    label: 'news-desk',
    job: 'Trades HBAR on headline sentiment through SaucerSwap.',
    venue: 'hedera',
    score: 'pnl',
    limit: 150,
    unit: 'HBAR',
    maxTrade: 50,
    utilityBlock: 'news-api',
    traderBlock: 'saucerswap-swap',
    prompt: 'Buy on strongly positive news, cut losses at -5%.',
  },
  {
    label: 'eth-desk',
    job: 'Trades tETH against tUSD in the guarded Uniswap v4 pool.',
    venue: 'sepolia',
    score: 'pnl',
    limit: 100,
    unit: 'tUSD',
    maxTrade: 25,
    utilityBlock: 'price-feed',
    traderBlock: 'uniswap-swap',
    prompt: 'Mean-revert small. Never exceed the per-swap cap.',
  },
];
