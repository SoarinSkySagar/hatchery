import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AgentRow, Finding, LogLine, Team } from './types';
import { API_URL, readHeaders } from './api';
import { useSession } from './session';
import { USERNAME_RE, rootNameOf } from './username';
import { entryTime } from './time';

export { API_URL };

export interface TraderView {
  name: string; instrument: string; venue: string; status: string; rep: number; limit: number;
  V0: number; floor: number; stopLoss: number; takeProfit: number | null;
  value: number | null; exposure: number | null;
  position: { isLong: boolean; margin: number; size: number } | null; orders: number;
}
export interface DeskView {
  label: string; name: string; venue: string; asset: string; capital: number; rep: number; status: string;
  price: number | null; stale: boolean; traders: TraderView[];
}
export interface EpochView { epoch: number; root: string; leaves: number; sealed: boolean; hcsTx: string | null }

interface Snapshot {
  risk?: { rho: number; cleanEpochs: number };
  desks?: DeskView[];
  epochs?: EpochView[];
  rootName: string;
  budget: { total: number; unit: 'HBAR'; epoch: number };
  teams: Team[];
  agents: (AgentRow & { hederaAccountId: string })[];
  activity: LogLine[];
  findings: Finding[];
  generatedAt?: number;
}

/** How often the dashboard reads the tree again while the tab is visible. */
export const SNAPSHOT_REFRESH_MS = 10_000;

/**
 * `unavailable`: the API answered but has no tree to show (not ready, no such user). `offline`: the Hatchery API could
 * not be reached at all. Neither ever falls back to made-up numbers.
 */
export type Source = 'loading' | 'live' | 'unavailable' | 'offline';

/**
 * Whose tree the dashboard shows: `own` (the signed-in user's tree) or `public` (any user's tree, from
 * `?u=<username>`; reads are public). The dashboard is for signed-in users with a username only.
 */
export type Mode = 'own' | 'public';

export interface Data {
  source: Source;
  mode: Mode;
  /** The username whose tree this is. */
  owner: string;
  /** Why the tree is not shown, when source is `unavailable`. */
  problem: string | null;
  rootName: string;
  budget: { total: number; unit: string; epoch: number };
  teams: Team[];
  agents: AgentRow[];
  risk: { rho: number; cleanEpochs: number };
  desks: DeskView[];
  epochs: EpochView[];
  activity: LogLine[];
  findings: Finding[];
  /** When the shown snapshot was read (unix ms), 0 before the first read. */
  readAt: number;
  agentsForTeam: (team: Team) => AgentRow[];
  findAgent: (name: string) => { agent: AgentRow; team: Team | null; hederaAccountId?: string } | null;
  findTeam: (label: string) => Team | null;
  /** Stop viewing another user's public tree (back to your own). */
  leave: () => void;
}

type TreeData = Omit<Data, 'mode' | 'leave'>;

/** A tree that is not loaded: empty, never sample numbers. */
const emptyTree = (owner: string, source: Source, problem: string | null): TreeData => ({
  source,
  owner,
  problem,
  rootName: rootNameOf(owner),
  budget: { total: 0, unit: 'HBAR', epoch: 0 },
  teams: [],
  agents: [],
  risk: { rho: 1, cleanEpochs: 0 },
  desks: [],
  epochs: [],
  activity: [],
  findings: [],
  readAt: 0,
  agentsForTeam: () => [],
  findAgent: () => null,
  findTeam: () => null,
});

const Ctx = createContext<Data | null>(null);

/**
 * The network of an agent's line, from the desk it belongs to (its venue in the snapshot), not from the API's text
 * label: a desk's agents log to Hedera topics even when the desk trades on Sepolia. Desk interventions (start, pause,
 * resume) name their desk template. Agents outside a desk keep the API's label.
 */
function networkOf(l: LogLine, desks: DeskView[], byName: Map<string, AgentRow>): LogLine['chain'] {
  const venue = (v: string): LogLine['chain'] => (v === 'sepolia' ? 'Sepolia' : 'Hedera');
  const team = byName.get(l.agent)?.team;
  const desk = desks.find((d) => l.agent === d.name || l.agent.endsWith(`.${d.name}`) || (team && team === d.label));
  if (desk) return venue(desk.venue);
  if (l.kind === 'intervention') {
    if (/eth-desk/.test(l.text) || /"network":"sepolia"/.test(l.text)) return 'Sepolia';
    if (/hbar-desk/.test(l.text) || /"network":"hedera"/.test(l.text)) return 'Hedera';
  }
  return l.chain;
}

function fromSnapshot(s: Snapshot, owner: string): TreeData {
  const byName = new Map(s.agents.map((a) => [a.name, a]));
  const now = Date.now();
  const desks = s.desks ?? [];
  return {
    source: 'live',
    owner,
    problem: null,
    rootName: s.rootName,
    budget: s.budget,
    teams: s.teams,
    agents: s.agents,
    risk: s.risk ?? { rho: 1, cleanEpochs: 0 },
    desks,
    epochs: s.epochs ?? [],
    activity: s.activity.map((l) => ({ ...l, at: entryTime(l, now), chain: networkOf(l, desks, byName) })),
    findings: s.findings.map((f) => ({ ...f, at: entryTime(f, now) })),
    readAt: now,
    agentsForTeam: (team) => s.agents.filter((a) => a.team === team.label),
    findAgent: (name) => {
      const a = byName.get(name);
      if (!a) return null;
      return { agent: a, team: s.teams.find((t) => t.label === a.team) ?? null, hederaAccountId: a.hederaAccountId };
    },
    findTeam: (label) => s.teams.find((t) => t.label === label) ?? null,
  };
}

/** Why a user's snapshot is missing: the snapshot is 404 until the tree is ready, so ask the user record. */
async function whyMissing(owner: string, own: boolean, token: string | null): Promise<string> {
  try {
    const r = await fetch(`${API_URL}/api/users/${encodeURIComponent(owner)}`, { headers: readHeaders(own ? token : null), signal: AbortSignal.timeout(10000) });
    if (r.status === 404) return `There is no Hatchery user named “${owner}”.`;
    const u = (await r.json()) as { status?: string; error?: string };
    if (u.status === 'failed') return `${own ? 'Your' : 'This'} tree could not be set up${u.error ? `: ${u.error}` : '.'}`;
    if (u.status && u.status !== 'ready') return `${own ? 'Your' : 'This'} tree is still being set up on the testnets.`;
  } catch {
    /* fall through */
  }
  return 'The tree has no snapshot yet.';
}

const queryUser = (search: string) => {
  const u = new URLSearchParams(search).get('u')?.trim().toLowerCase();
  return u && USERNAME_RE.test(u) ? u : null;
};

/**
 * Fetches the snapshot of the tree being viewed: `?u=<username>` (any user, public), else the signed-in user's tree
 * (`own`, the signed-in username; the dashboard's guard only renders this for a session with a username). A `?u` view
 * sticks while moving between dashboard pages.
 */
export function DataProvider({ own, children }: { own: string; children: ReactNode }) {
  const { session } = useSession();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [viewing, setViewing] = useState<string | null>(() => queryUser(search));

  useEffect(() => {
    const q = queryUser(search);
    if (q) {
      if (q !== viewing) setViewing(q);
    } else if (viewing) {
      // Links inside the dashboard drop the query: put it back so the view (and the URL to share) stays
      const p = new URLSearchParams(search);
      p.set('u', viewing);
      navigate({ pathname, search: `?${p}` }, { replace: true });
    }
  }, [search, pathname, viewing, navigate]);

  const owner = viewing ?? own;
  // a private tree is served to its owner only: the owner's own reads carry the session token
  const ownToken = owner === own ? session?.token ?? null : null;
  const mode: Mode = owner === own ? 'own' : 'public';
  const [tree, setTree] = useState<TreeData>(() => emptyTree(owner, 'loading', null));

  useEffect(() => {
    let alive = true;
    setTree(emptyTree(owner, 'loading', null));
    const load = async () => {
      try {
        const r = await fetch(`${API_URL}/api/u/${encodeURIComponent(owner)}/snapshot`, { headers: readHeaders(ownToken), signal: AbortSignal.timeout(20000) });
        if (r.status === 404) {
          const why = await whyMissing(owner, owner === own, ownToken);
          if (alive) setTree((t) => (t.source === 'live' && t.owner === owner ? t : emptyTree(owner, 'unavailable', why)));
          return;
        }
        if (!r.ok) throw new Error(String(r.status));
        const s = (await r.json()) as Snapshot;
        if (alive) setTree(fromSnapshot(s, owner));
      } catch {
        // Keep the last good snapshot through a hiccup; with none, say the API is not answering
        if (alive) setTree((t) => (t.source === 'live' && t.owner === owner ? t : emptyTree(owner, 'offline', `The Hatchery API at ${API_URL} is not reachable.`)));
      }
    };
    // Live: read again every 10 s while the tab is visible; a hidden tab stops reading and catches up when shown
    let id: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (id === null) id = setInterval(() => void load(), SNAPSHOT_REFRESH_MS);
    };
    const stop = () => {
      if (id !== null) clearInterval(id);
      id = null;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        void load();
        start();
      }
    };
    void load();
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [owner, own, ownToken]);

  const leave = useCallback(() => {
    setViewing(null);
    navigate('/app');
  }, [navigate]);

  const value = useMemo<Data>(() => ({ ...tree, mode, leave }), [tree, mode, leave]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData(): Data {
  const c = useContext(Ctx);
  if (!c) throw new Error('useData outside DataProvider');
  return c;
}

/** The small status note in the top bar: says whether the numbers are live. */
export function SourceNote() {
  const { source } = useData();
  const text =
    source === 'live' ? 'Live testnet data'
    : source === 'loading' ? 'Loading…'
    : source === 'offline' ? 'API not reachable'
    : 'Not available';
  return (
    <span className="note shell__synthetic" title={`Hatchery API: ${API_URL}`}>
      <span className="note__dot" /> {text}
    </span>
  );
}
