import type { Stack } from '../stack/schema';

export type Role = 'root' | 'elder' | 'lead' | 'utility' | 'trader';
export type AgentStatus = 'active' | 'paused' | 'pruned';

export interface AgentNode {
  /** Full ENS name, e.g. trader.alpha.hatchery.eth */
  name: string;
  label: string;
  role: Role;
  parent: string | null;
  team?: string;
  hederaAccountId: string;
  evmAddress: `0x${string}`;
  sepoliaAddress?: `0x${string}`;
  topics: { log: string; commands?: string; reports?: string };
  erc8004Id?: bigint;
  status: AgentStatus;
  /** Spending limit in HBAR (traders) */
  limit: number;
  fitness: number;
  strikes: number;
  generation: number;
  /** Team this one was bred from (set by reproduction). */
  parentTeam?: string;
  genome: Record<string, number>;
}

export interface Tree {
  root: string;
  nodes: Record<string, AgentNode>;
  commonsTopic: string;
  epoch: number;
  budget: number;
  /** The stack each live team was spawned from (runtime reads block ids, params, prompt, maxTrade). */
  stacks?: Record<string, Stack>;
}
