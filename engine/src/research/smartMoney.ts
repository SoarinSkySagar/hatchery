/**
 * Smart money (docs/superpowers/specs/2026-12-06-smart-money-design.md): the accounts winning right now on Hyperliquid's
 * public leaderboard, what they hold in a coin and what they traded in it over 24 h. Read only, no key. Every call is
 * cached and time-boxed; a source that is down means no data, never an exception.
 */
export interface SmartAccount {
  address: string;
  accountValue: number;
  weekRoi: number;
}

export interface HoldingRead {
  address: string;
  weekRoi: number;
  /** Signed position size in the coin (negative = short). */
  size: number;
  /** 24 h fills in the coin, USD notional bought and sold. */
  buyUsd: number;
  sellUsd: number;
}

const LEADERBOARD = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';
const INFO = 'https://api.hyperliquid.xyz/info';
const LEADERBOARD_TTL = 6 * 3600_000;
const STATE_TTL = 15 * 60_000;
const MAX_CANDIDATES = 200;
const MAX_HOLDERS = 20;
/** A positions refresh stops starting new requests after this long (a hung API must not hold a researcher for minutes). */
const REFRESH_DEADLINE = 90_000;

type Window = { pnl: string; roi: string; vlm: string };
const num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : NaN);

/** Winning accounts that are not market makers: large, profitable over the month, a real weekly return, top 200. */
export function pickCandidates(rows: unknown[]): SmartAccount[] {
  const out: SmartAccount[] = [];
  for (const r of rows as { ethAddress?: string; accountValue?: string; windowPerformances?: [string, Window][] }[]) {
    const w = Object.fromEntries(r.windowPerformances ?? []) as Record<string, Window | undefined>;
    const value = num(r.accountValue), roi = num(w.week?.roi), weekPnl = num(w.week?.pnl), vlm = num(w.week?.vlm), monthPnl = num(w.month?.pnl);
    if (!r.ethAddress || !(value >= 100_000) || !(monthPnl > 0) || !(roi > 0 && roi < 5) || !(weekPnl >= 10_000) || !(vlm < 200 * value)) continue;
    out.push({ address: r.ethAddress, accountValue: value, weekRoi: roi });
  }
  return out.sort((a, b) => b.weekRoi - a.weekRoi).slice(0, MAX_CANDIDATES);
}

/**
 * One account: 0.7 x the side it holds + 0.3 x its 24 h net buying; weighted by its weekly return (at most 1).
 * Confidence grows with agreement and with the number of accounts (full at 5), never above 0.9.
 */
export function smartReading(holders: HoldingRead[]): { direction: 1 | -1; confidence: number; n: number; net: number } | null {
  const n = holders.length;
  if (n < 2) return null;
  let sw = 0, swd = 0;
  for (const h of holders) {
    const flow = h.buyUsd + h.sellUsd > 0 ? (h.buyUsd - h.sellUsd) / (h.buyUsd + h.sellUsd) : 0;
    const d = 0.7 * Math.sign(h.size) + 0.3 * flow;
    const w = Math.min(1, Math.max(0, h.weekRoi));
    sw += w;
    swd += w * d;
  }
  if (sw <= 0) return null;
  const net = swd / sw;
  if (Math.abs(net) < 0.05) return null;
  return { direction: net > 0 ? 1 : -1, confidence: Math.min(0.9, Math.abs(net)) * Math.min(1, n / 5), n, net };
}

/**
 * `opts.candidates`: a fixed list of winning accounts (a snapshot shipped with the code) instead of downloading the
 * ~38 MB leaderboard; positions and fills are still read live. The demo profile uses it to stay within 512 MB.
 */
export function makeSmartMoney(f: typeof fetch = fetch, nowMs: () => number = Date.now, opts: { candidates?: SmartAccount[] } = {}) {
  let board: { at: number; accounts: SmartAccount[] } | null = null;
  let states: { at: number; byAddress: Map<string, { coin: string; size: number }[]> } | null = null;
  const fills = new Map<string, { at: number; list: { coin: string; usd: number; buy: boolean }[] }>();
  // Every desk's researcher ticks at the same moment: one refresh in flight is shared, never repeated per desk
  let boardP: Promise<SmartAccount[]> | null = null;
  let statesP: Promise<Map<string, { coin: string; size: number }[]>> | null = null;
  const fillsP = new Map<string, Promise<{ coin: string; usd: number; buy: boolean }[]>>();
  const ok = async (r: Response) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  const info = async (body: object) => ok(await f(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }));

  async function candidates() {
    if (opts.candidates) return opts.candidates;
    if (board && nowMs() - board.at < LEADERBOARD_TTL) return board.accounts;
    boardP ??= (async () => {
      const j = (await ok(await f(LEADERBOARD, { signal: AbortSignal.timeout(60_000) }))) as { leaderboardRows?: unknown[] };
      const accounts = pickCandidates(j.leaderboardRows ?? []);
      board = accounts.length ? { at: nowMs(), accounts } : null; // an empty board is not kept: try again next tick
      return accounts;
    })().finally(() => { boardP = null; });
    return boardP;
  }

  async function positions(accounts: SmartAccount[]) {
    if (states && nowMs() - states.at < STATE_TTL) return states.byAddress;
    statesP ??= refreshPositions(accounts).finally(() => { statesP = null; });
    return statesP;
  }

  async function refreshPositions(accounts: SmartAccount[]) {
    const byAddress = new Map<string, { coin: string; size: number }[]>();
    const started = nowMs();
    for (let i = 0; i < accounts.length; i += 5) {
      if (nowMs() - started > REFRESH_DEADLINE) break;
      await Promise.all(accounts.slice(i, i + 5).map(async (a) => {
        try {
          const s = (await info({ type: 'clearinghouseState', user: a.address })) as { assetPositions?: { position: { coin: string; szi: string } }[] };
          byAddress.set(a.address, (s.assetPositions ?? []).map((p) => ({ coin: p.position.coin, size: num(p.position.szi) })).filter((p) => Number.isFinite(p.size) && p.size !== 0));
        } catch { /* this account is skipped this round */ }
      }));
    }
    states = { at: nowMs(), byAddress };
    return byAddress;
  }

  async function fillsOf(address: string) {
    const c = fills.get(address);
    if (c && nowMs() - c.at < STATE_TTL) return c.list;
    let p = fillsP.get(address);
    if (!p) {
      p = (async () => {
        try {
          const j = (await info({ type: 'userFillsByTime', user: address, startTime: nowMs() - 86_400_000 })) as { coin: string; px: string; sz: string; side: string }[];
          const list = (Array.isArray(j) ? j : []).map((x) => ({ coin: x.coin, usd: num(x.px) * num(x.sz), buy: x.side === 'B' })).filter((x) => Number.isFinite(x.usd));
          fills.set(address, { at: nowMs(), list });
          return list;
        } catch {
          return []; // no fills term this time; not cached, so the next tick tries again
        }
      })().finally(() => fillsP.delete(address));
      fillsP.set(address, p);
    }
    return p;
  }

  return {
    /** The best-performing candidates that hold `coin` now (at most 20), with their 24 h fills in it. */
    async holdings(coin: 'ETH' | 'HBAR'): Promise<HoldingRead[]> {
      try {
        const accounts = await candidates();
        if (accounts.length === 0) return [];
        const pos = await positions(accounts);
        const holders = accounts.filter((a) => pos.get(a.address)?.some((p) => p.coin === coin)).slice(0, MAX_HOLDERS);
        return await Promise.all(holders.map(async (a) => {
          const fs = (await fillsOf(a.address)).filter((x) => x.coin === coin);
          return {
            address: a.address, weekRoi: a.weekRoi, size: pos.get(a.address)!.find((p) => p.coin === coin)!.size,
            buyUsd: fs.filter((x) => x.buy).reduce((s, x) => s + x.usd, 0), sellUsd: fs.filter((x) => !x.buy).reduce((s, x) => s + x.usd, 0),
          };
        }));
      } catch {
        return [];
      }
    },
  };
}
