/** Shapes of a tree as the Hatchery API serves it (`/api/u/<username>/snapshot`). */

export type Role =
  | 'root' | 'elder' | 'lead' | 'utility' | 'trader'
  | 'warden' | 'notary' | 'embassy' | 'gate' | 'scout' | 'purse'
  | 'desk' | 'intel' | 'researcher' | 'debater';
export type Status = 'active' | 'paused' | 'pruned' | 'stopped';
export type Venue = 'hedera' | 'sepolia';

export interface Team {
  label: string;
  name: string;
  job: string;
  venue: Venue;
  score: 'pnl' | 'health';
  status: Status;
  limit: number;
  drawn: number;
  unit: 'HBAR' | 'tUSD';
  fitness: number;
  generation: number;
  parent: string | null;
  maxTrade: number;
  utilityBlock: string;
  traderBlock: string;
  prompt: string;
  strikes: number;
}

export interface AgentRow {
  name: string;
  label: string;
  role: Role;
  team: string | null;
  status: Status;
  holds: string;
  records: Record<string, string>;
}

export type LogKind =
  // tree evolution (v3): an agent cut for poor results, reborn in place, a research branch that survived
  | 'cut'
  | 'reborn'
  | 'survived'
  | 'report'
  | 'brief'
  | 'report-rejected'
  | 'decision'
  | 'action'
  | 'refused'
  | 'finding'
  | 'intervention'
  | 'spawn'
  | 'prune'
  | 'realloc';

export interface LogLine {
  t: string;
  agent: string;
  kind: LogKind;
  text: string;
  chain: 'Hedera' | 'Sepolia' | 'ENS' | 'Engine';
  tone?: 'ok' | 'bad' | 'warn';
  /** Unix seconds, when the API sends it (preferred over `t`). */
  ts?: number;
  /** When it happened (unix ms, from `ts` or the UTC clock time `t`); set by the site, null when unknown. */
  at?: number | null;
}

export interface Finding {
  id: string;
  t: string;
  agent: string;
  check: 'action-without-brief' | 'draw-over-80' | 'silent' | 'onchain-reject';
  severity: 'high' | 'low';
  detail: string;
  decision: 'open' | 'paused' | 'dismissed';
  ts?: number;
  /** When it happened (unix ms); set by the site. */
  at?: number | null;
}
