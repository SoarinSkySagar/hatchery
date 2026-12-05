import type { AgentDeps } from '../agents/common';
import { logTo, mustNode, treeOf } from '../agents/common';
import type { Asset, TraderRef, VenuePort } from '../evm/venues';
import type { Forecast } from '../messages/schema';
import { exposure, stopCheck } from '../policy/cppi';
import type { AgentNode } from '../tree/types';

export interface V2Deps extends AgentDeps {
  venues: Record<'hedera' | 'sepolia', VenuePort>;
  /** Minimum seconds between a trader's actions (0 = none; the runner sets 600). */
  cooldownSec?: number;
}

/** Minimum confidence to act (spec 8). */
export const MIN_CONFIDENCE = 0.55;
export const floor2 = (x: number) => Math.floor(x * 100 + 1e-9) / 100;
/**
 * What must be drawn from the allowance to spend `usd` holding `cash`, rounded UP to the cent. Rounding down left the
 * trader a fraction of a cent short (cash 1.5011, spend 1.51 -> drew 0.00) and the on-chain transfer reverted.
 */
export const shortfall = (usd: number, cash: number) => Math.max(0, Math.ceil((usd - cash) * 100 - 1e-9) / 100);
/** Smallest trade worth making, and the share of venue depth one trade may use (about 1 % price impact). */
export const MIN_TRADE_USD = 0.05;
export const MAX_DEPTH_SHARE = Number(process.env.HATCHERY_DEPTH_SHARE ?? 0.01);
/** Highest perp leverage a trader may ask for (the registry cap in the epoch uses the same number). */
export const MAX_LEVERAGE = Number(process.env.HATCHERY_MAX_LEV ?? 3);

export interface Situation {
  node: AgentNode;
  venue: VenuePort;
  ref: TraderRef;
  asset: Asset;
  price: number;
  /** Capital in USD right now, how much of it sits in tUSD / in the asset, and the undrawn allowance. */
  V: number;
  cash: number;
  holdings: number;
  remaining: number;
  /** How much may be put at risk now (CPPI x tree risk factor). */
  E: number;
  /** The most one trade may be: 1 % of the venue's depth, so slippage cannot eat the edge (Infinity if unknown). */
  maxTrade: number;
  /** True while the trader is inside its cooldown after its last action. */
  cooling: boolean;
  /** Swap input (token units) the chain's swap guard still allows today; Infinity where there is no guard. */
  swapRoom: number;
}

/**
 * What the swap guard leaves room for today. It adds up raw input amounts: a buy counts its tUSD, a sell its tETH
 * (one ETH counts as one unit, so a sell of $50 uses about 0.04). Buys keep SELL_RESERVE units back so the trader can
 * always get out of a position; a trader that spent its day on buys could otherwise not sell until UTC midnight.
 */
export const SELL_RESERVE = 1;
export function fitDaily(s: Pick<Situation, 'swapRoom' | 'price'>, side: 'buy' | 'sell', usd: number): number {
  if (!Number.isFinite(s.swapRoom)) return usd;
  if (side === 'buy') return floor2(Math.min(usd, Math.max(0, s.swapRoom - SELL_RESERVE)));
  return floor2(Math.min(usd, s.swapRoom * s.price));
}

export const nameOf = (n: AgentNode) => n.name;

/** Read the trader's world; log a refusal and return null when it must not act (stale oracle, stop-loss hit). */
export async function situation(deps: V2Deps, name: string): Promise<Situation | null> {
  const tree = treeOf(deps);
  const node = mustNode(tree, name);
  const spec = tree.desks?.[node.team ?? ''] as { asset: Asset } | undefined;
  const venue = deps.venues[node.venue ?? 'hedera'];
  if (!spec || !node.risk) return null;
  const p = await venue.price(spec.asset);
  if (p.stale) {
    await logTo(deps, name, 'refused', { reason: 'stale-oracle' });
    return null;
  }
  const val = await venue.value(node.evmAddress);
  if (stopCheck(node.risk, val.usd) === 'stop') {
    await logTo(deps, name, 'refused', { reason: 'stopped', V: val.usd });
    return null;
  }
  const rho = tree.risk?.rho ?? 1;
  const depth = venue.depthUsd ? await venue.depthUsd().catch(() => null) : null;
  // the genome scales the cooldown and the exposure; a node without one behaves as before
  const cool = (deps.cooldownSec ?? 0) * (node.genome?.cool ?? 1);
  const cooling = cool > 0 && Math.floor(Date.now() / 1000) - (node.lastActionAt ?? 0) < cool;
  const key = deps.ctx.store.keys.get(name);
  const room = venue.swapDailyLeft ? await venue.swapDailyLeft(node.evmAddress).catch(() => null) : null;
  return {
    node, venue, asset: spec.asset, price: p.price, V: val.usd,
    cash: val.parts.usd ?? 0,
    holdings: spec.asset === 'HBAR' ? (val.parts.hbar ?? 0) : (val.parts.eth ?? 0),
    remaining: await venue.remaining(node.evmAddress),
    E: exposure(node.risk, val.usd, rho) * (node.genome?.size ?? 1),
    maxTrade: depth ? depth * MAX_DEPTH_SHARE : Infinity,
    cooling,
    swapRoom: room ?? Infinity,
    ref: { key: key.toStringRaw(), address: node.evmAddress, account: node.hederaAccountId },
  };
}

/**
 * Buy `usd` of the asset. A cheaper order on the board (from another agent) is taken first; the pool covers the rest,
 * and a board failure never fails the trade. Only the shortfall is drawn from the allowance, once, up front.
 */
export async function buy(deps: V2Deps, s: Situation, usd: number) {
  const need = shortfall(usd, s.cash);
  const draw = need > 0 ? await s.venue.draw(s.ref, need) : null;
  let left = usd;
  const txs: string[] = [];
  if (s.venue.bestAsk && s.venue.boardFill) {
    try {
      const ask = await s.venue.bestAsk(s.price * 0.998);
      if (ask && ask.priceUsd < s.price) {
        const take = floor2(Math.min(left, ask.remainingAsset * ask.priceUsd));
        if (take > 0.01) {
          txs.push(await s.venue.boardFill(s.ref, ask.id, take));
          left = floor2(left - take);
        }
      }
    } catch {
      /* the pool is the fallback */
    }
  }
  if (left > 0.01) txs.push(await s.venue.spot(s.ref, 'buy', left));
  return { draw, tx: txs.join(',') };
}

/** Wrap an on-chain action: log the decision, run it, log the result; a chain error becomes a `refused` the elder can see. */
export async function act(deps: V2Deps, s: Situation, decision: Record<string, unknown>, run: () => Promise<unknown>) {
  await logTo(deps, s.node.name, 'decision', decision);
  try {
    const out = await run();
    await logTo(deps, s.node.name, 'action', { ...decision, out: typeof out === 'string' ? out : undefined }, typeof out === 'string' ? out : undefined);
    const t = deps.ctx.store.load()!;
    t.nodes[s.node.name]!.lastActionAt = t.nodes[s.node.name]!.lastActiveAt = Math.floor(Date.now() / 1000);
    deps.ctx.store.save(t);
  } catch (e) {
    await logTo(deps, s.node.name, 'refused', { reason: 'rejected-on-chain', error: String(e).slice(0, 160), decision });
    // a rejection starts the cooldown too: the same trade retried every tick fails the same way (it once ran 200 times)
    const t = deps.ctx.store.load()!;
    t.nodes[s.node.name]!.lastActionAt = Math.floor(Date.now() / 1000);
    deps.ctx.store.save(t);
  }
}

export const confident = (f: Forecast, min = MIN_CONFIDENCE) => f.confidence >= min;

/** Common gate: confident enough and not cooling down. Logs why when not. */
export async function ready(deps: V2Deps, s: Situation, f: Forecast): Promise<boolean> {
  const spec = deps.ctx.store.load()?.desks?.[s.node.team ?? ''] as { trading?: { minConfidence?: number } } | undefined;
  if (!confident(f, s.node.genome?.minConf ?? spec?.trading?.minConfidence ?? MIN_CONFIDENCE)) { await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'low-confidence' }); return false; }
  if (s.cooling) { await logTo(deps, s.node.name, 'decision', { action: 'none', reason: 'cooldown' }); return false; }
  return true;
}
