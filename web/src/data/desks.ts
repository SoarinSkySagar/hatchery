import { useCallback, useEffect, useState } from 'react';
import { API_URL, ApiError, api, apiErrorText, readHeaders } from './api';
import { useSession } from './session';

/** One entry of `GET /api/u/:username/desks`. */
export interface Desk {
  template: 'hbar-desk' | 'eth-desk';
  title: string;
  venue: 'hedera' | 'sepolia';
  network: string;
  chainId: number;
  trades: string;
  status: 'not started' | 'starting' | 'active' | 'paused' | 'failed';
  error?: string;
  funding: {
    address: string | null;
    tokens: { symbol: 'tUSD' | 'HBAR' | 'ETH'; address?: string; purpose: string }[];
    balances: { tusdFree: number; tusdAllocated: number; gas: number } | null;
  };
}

export interface DesksState {
  desks: Desk[] | null;
  readError: string | null;
  /** Read the desks again now. */
  refresh: () => void;
  /** Change one desk locally (an answer from start/pause/resume), then read again. */
  patch: (template: Desk['template']) => (d?: Partial<Desk>) => void;
}

const REFRESH_MS = 15_000;
const STARTING_REFRESH_MS = 4_000;

export const gasOf = (d: Pick<Desk, 'venue'>) => (d.venue === 'hedera' ? 'HBAR' : 'ETH');

/**
 * The root pays its traders' fees and the transactions that hand them tUSD (Sepolia `approve`, Hedera allowances).
 * Under these amounts an epoch skips the network (engine: root reserve 1 HBAR / 0.0005 ETH, traders topped up to
 * 2 HBAR / 0.0008 ETH each), so the free tUSD stays in the root. `suggest` is a comfortable deposit.
 */
export const GAS_NEED = { hedera: { min: 3, suggest: 10 }, sepolia: { min: 0.002, suggest: 0.005 } } as const;

/** The root's fee balance is too low for an epoch to hand out tUSD or pay the traders' fees. */
export const lowGas = (d: Pick<Desk, 'venue'>, gas: number | undefined | null) =>
  gas != null && gas < GAS_NEED[d.venue === 'hedera' ? 'hedera' : 'sepolia'].min;

/** One plain sentence telling the owner what to deposit. */
export const lowGasText = (d: Pick<Desk, 'venue'>, gas: number) => {
  const n = GAS_NEED[d.venue === 'hedera' ? 'hedera' : 'sepolia'];
  const unit = gasOf(d);
  return `Only ${gas} ${unit} for fees: this address pays the transactions that hand tUSD to your traders and their fees, so the epoch skips it and the free tUSD stays here. Deposit at least ${n.suggest} ${unit} with “Deposit ${unit}” below; the next epoch then hands the tUSD out.`;
};

/** The agents a desk start creates, by template (what the engine spawns; shown until the tree lists them). */
export const DESK_AGENTS: Record<Desk['template'], string[]> = {
  'hbar-desk': ['the desk (briefs its traders)', 'intel (plans the call)', 'news, social and smart-money researchers', 'spot, perps and buyer traders on Hedera'],
  'eth-desk': ['the desk (briefs its traders)', 'intel (plans the call)', 'news, social and smart-money researchers', 'spot and buyer traders on the Sepolia Uniswap v4 pool'],
};

/** Move the page to a desk's funding block and put the keyboard there. */
export function goToFunding(template: Desk['template']) {
  const el = document.getElementById(`fund-${template}`);
  if (!el) return;
  el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
}

/**
 * The desks of a tree (`GET /api/u/:username/desks`), read every 15 s (every 4 s while one is starting), paused while
 * the tab is hidden. The owner's reads carry the token and go to the built-in API only: they hold deposit addresses.
 */
export function useDesks(username: string, owner: boolean): DesksState {
  const { session } = useSession();
  const [desks, setDesks] = useState<Desk[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  const token = owner ? session?.token ?? null : null;
  const starting = desks?.some((d) => d.status === 'starting') ?? false;

  useEffect(() => {
    let alive = true;
    const path = `/api/u/${encodeURIComponent(username)}/desks`;
    const load = async () => {
      try {
        let body: { desks: Desk[] };
        if (owner) body = await api<{ desks: Desk[] }>(path, { token, timeoutMs: 15000 });
        else {
          const r = await fetch(`${API_URL}${path}`, { headers: readHeaders(null), signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw new ApiError(r.status, r.status === 404 ? 'no desks to show for this tree' : `the API answered ${r.status}`);
          body = (await r.json()) as { desks: Desk[] };
        }
        if (!alive) return;
        setDesks(body.desks);
        setReadError(null);
      } catch (e) {
        if (alive) setReadError(`The desks could not be read: ${apiErrorText(e)}.`);
      }
    };
    let id: ReturnType<typeof setInterval> | null = null;
    const startTimer = () => {
      if (id === null) id = setInterval(() => void load(), starting ? STARTING_REFRESH_MS : REFRESH_MS);
    };
    const stopTimer = () => {
      if (id !== null) clearInterval(id);
      id = null;
    };
    const onVisibility = () => {
      if (document.hidden) stopTimer();
      else {
        void load();
        startTimer();
      }
    };
    void load();
    if (!document.hidden) startTimer();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      stopTimer();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [username, owner, token, round, starting]);

  const patch = useCallback(
    (template: Desk['template']) => (d?: Partial<Desk>) => {
      if (d) setDesks((cur) => cur?.map((x) => (x.template === template ? { ...x, ...d } : x)) ?? cur);
      refresh();
    },
    [refresh],
  );

  return { desks, readError, refresh, patch };
}
