import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import * as sample from './demo';
import type { AgentRow, Finding, LogLine, Team } from './demo';
import { findTeam as sampleFindTeam } from './stack';
import { API_URL, readHeaders } from './api';
import { useSession } from './session';
import { USERNAME_RE, rootNameOf } from './username';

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
}

/** `unavailable`: a user's tree was asked for and the API could not give it (not ready, no such user, API down). */
export type Source = 'loading' | 'live' | 'sample' | 'unavailable';

/**
 * Whose tree the dashboard shows: `demo` (synthetic sample, nobody signed in or no username yet), `own` (the
 * signed-in user's tree) or `public` (any user's tree, from `?u=<username>`; reads are public).
 */
export type Mode = 'demo' | 'own' | 'public';

export interface Data {
  source: Source;
  mode: Mode;
  /** The username whose tree this is; null in demo mode. */
  owner: string | null;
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
  agentsForTeam: (team: Team) => AgentRow[];
  findAgent: (name: string) => { agent: AgentRow; team: Team | null; hederaAccountId?: string } | null;
  findTeam: (label: string) => Team;
  /** Stop viewing another user's public tree (back to your own, or to the demo). */
  leave: () => void;
}

type TreeData = Omit<Data, 'mode' | 'leave'>;

const sampleData: TreeData = {
  source: 'sample',
  owner: null,
  problem: null,
  rootName: sample.ROOT_NAME,
  budget: sample.BUDGET,
  teams: sample.TEAMS,
  agents: [sample.findAgent(sample.ROOT_NAME)!.agent, sample.findAgent(`elder.${sample.ROOT_NAME}`)!.agent, ...sample.TEAMS.flatMap(sample.agentsForTeam)],
  risk: { rho: 1, cleanEpochs: 0 },
  desks: [],
  epochs: [],
  activity: sample.ACTIVITY,
  findings: sample.FINDINGS,
  agentsForTeam: sample.agentsForTeam,
  findAgent: (n) => sample.findAgent(n),
  findTeam: sampleFindTeam,
};

/** A user's tree that is not loaded: no sample numbers are shown under a real user's name. */
const emptyTree = (owner: string, source: Source, problem: string | null): TreeData => ({
  ...sampleData,
  source,
  owner,
  problem,
  rootName: rootNameOf(owner),
  budget: { total: 0, unit: 'HBAR', epoch: 0 },
  teams: [],
  agents: [],
  activity: [],
  findings: [],
  agentsForTeam: () => [],
  findAgent: () => null,
});

const Ctx = createContext<Data>({ ...sampleData, source: 'loading', mode: 'demo', leave: () => undefined });

function fromSnapshot(s: Snapshot, owner: string): TreeData {
  const byName = new Map(s.agents.map((a) => [a.name, a]));
  return {
    source: 'live',
    owner,
    problem: null,
    rootName: s.rootName,
    budget: s.budget,
    teams: s.teams,
    agents: s.agents,
    risk: s.risk ?? { rho: 1, cleanEpochs: 0 },
    desks: s.desks ?? [],
    epochs: s.epochs ?? [],
    activity: s.activity,
    findings: s.findings,
    agentsForTeam: (team) => {
      const rows = s.agents.filter((a) => a.team === team.label);
      return rows.length ? rows : sample.agentsForTeam(team);
    },
    findAgent: (name) => {
      const a = byName.get(name);
      if (!a) return null;
      return { agent: a, team: s.teams.find((t) => t.label === a.team) ?? null, hederaAccountId: a.hederaAccountId };
    },
    // A label the engine does not know keeps the sample page (the builder links to the team it drafts)
    findTeam: (label) => s.teams.find((t) => t.label === label) ?? sampleFindTeam(label),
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
 * Fetches the snapshot of the tree being viewed: `?u=<username>` (any user, public), else the signed-in user's tree,
 * else the synthetic sample (demo mode, no request). A `?u` view sticks while moving between dashboard pages.
 */
export function DataProvider({ children }: { children: ReactNode }) {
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

  const own = session?.username ?? null;
  const owner = viewing ?? own;
  // a private tree is served to its owner only: the owner's own reads carry the session token
  const ownToken = owner && owner === own ? session?.token ?? null : null;
  const mode: Mode = !owner ? 'demo' : owner === own ? 'own' : 'public';
  const [tree, setTree] = useState<TreeData>(() => (owner ? emptyTree(owner, 'loading', null) : sampleData));

  useEffect(() => {
    if (!owner) {
      setTree(sampleData);
      return;
    }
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
        if (alive) setTree((t) => (t.source === 'live' && t.owner === owner ? t : emptyTree(owner, 'unavailable', `The Hatchery API at ${API_URL} is not reachable.`)));
      }
    };
    void load();
    const id = setInterval(() => void load(), 20000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [owner, own, ownToken]);

  const leave = useCallback(() => {
    setViewing(null);
    navigate('/app');
  }, [navigate]);

  const value = useMemo<Data>(() => ({ ...tree, mode, leave }), [tree, mode, leave]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useData = () => useContext(Ctx);

/** The small status note in the top bar: says whether the numbers are real or sample. */
export function SourceNote() {
  const { source } = useData();
  const text =
    source === 'live' ? 'Live testnet data'
    : source === 'loading' ? 'Loading…'
    : source === 'unavailable' ? 'Not available'
    : 'Sample data (demo mode)';
  return (
    <span className="note shell__synthetic" title={`Hatchery API: ${API_URL}`}>
      <span className="note__dot" /> {text}
    </span>
  );
}
