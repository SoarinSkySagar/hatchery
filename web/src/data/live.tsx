import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import * as sample from './demo';
import type { AgentRow, Finding, LogLine, Team } from './demo';
import { findTeam as sampleFindTeam } from './stack';

/**
 * Where the engine's API lives: VITE_API_URL at build time (default http://localhost:8787, the API or its Docker
 * container on this machine). A hosted copy of the site can be pointed at another backend with `?api=<url>`, which
 * is remembered in this browser; `?api=` (empty) forgets it. The dashboard sends no secret, so this only chooses
 * where it reads from.
 */
function pickApiUrl(): string {
  const fallback = import.meta.env.VITE_API_URL ?? 'http://localhost:8787';
  try {
    const q = new URLSearchParams(window.location.search).get('api');
    if (q === '') localStorage.removeItem('hatchery.api');
    else if (q && /^https?:\/\/[^\s]+$/.test(q)) localStorage.setItem('hatchery.api', q.replace(/\/+$/, ''));
    return localStorage.getItem('hatchery.api') ?? fallback;
  } catch {
    return fallback; // storage blocked: use the built-in address
  }
}
export const API_URL: string = pickApiUrl();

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

export type Source = 'loading' | 'live' | 'sample';

export interface Data {
  source: Source;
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
  /** Re-read the engine snapshot now (after an action finishes). */
  refresh: () => Promise<void>;
}

const sampleData: Data = {
  source: 'sample',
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
  refresh: async () => undefined,
};

const Ctx = createContext<Data>({ ...sampleData, source: 'loading' });

function fromSnapshot(s: Snapshot, refresh: () => Promise<void>): Data {
  const byName = new Map(s.agents.map((a) => [a.name, a]));
  return {
    source: 'live',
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
    // A label the engine does not know (for example one just "spawned" in the builder) keeps the sample page
    findTeam: (label) => s.teams.find((t) => t.label === label) ?? sampleFindTeam(label),
    refresh,
  };
}

/** Fetches the engine snapshot; falls back to the sample data when the API is not reachable. */
export function DataProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Data>({ ...sampleData, source: 'loading' });

  const load: () => Promise<void> = useCallback(async () => {
    try {
      const r = await fetch(`${API_URL}/api/snapshot`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(String(r.status));
      setData(fromSnapshot((await r.json()) as Snapshot, load));
    } catch {
      setData((d) => (d.source === 'live' ? d : sampleData));
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 20000);
    return () => clearInterval(id);
  }, [load]);

  return <Ctx.Provider value={useMemo(() => data, [data])}>{children}</Ctx.Provider>;
}

export const useData = () => useContext(Ctx);

/** The small status note in the top bar: says whether the numbers are real or sample. */
export function SourceNote() {
  const { source } = useData();
  const text = source === 'live' ? 'Live testnet data' : source === 'loading' ? 'Loading…' : 'Sample data (engine API not reachable)';
  return (
    <span className="note shell__synthetic" title={`Engine API: ${API_URL}`}>
      <span className="note__dot" /> {text}
    </span>
  );
}
