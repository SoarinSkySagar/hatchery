import type { Stack } from '../stack/schema';

export type Role =
  | 'root' | 'elder' | 'lead' | 'utility' | 'trader'
  // v2: permanent children of the root
  | 'warden' | 'notary' | 'embassy' | 'gate' | 'scout' | 'purse'
  // v2: desks and their research
  | 'desk' | 'intel' | 'researcher' | 'debater';

/** CPPI parameters of a trader (spec 6.2). */
export interface RiskState {
  V0: number;
  s: number;
  t?: number;
  mBase: number;
  mLoss: number;
  mRisk: number;
  k: number;
}
export type AgentStatus = 'active' | 'paused' | 'pruned' | 'stopped';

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
  topics: { log: string; commands?: string; reports?: string; peers?: string; inbound?: string; outbound?: string };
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
  // ---- v2 ----
  /** Durable nodes have their own chain identity; task nodes live inside their host's (default true). */
  durable?: boolean;
  /** Reputation (spec 6.3), default 1. */
  rep?: number;
  /** LLM calls this node may spend this epoch. */
  compute?: number;
  depth?: number;
  topic?: string;
  /** Where a researcher reads: set on task nodes; durable researchers use topic = their source. */
  source?: 'news' | 'social';
  side?: 'bull' | 'bear';
  instrument?: 'spot' | 'perps' | 'buyer';
  venue?: 'hedera' | 'sepolia';
  risk?: RiskState;
  /** Capital value at the last epoch, for the epoch's return. */
  lastValue?: number;
  /** Perp leverage cap last written to the chain registry (the epoch rewrites it when the config changes). */
  capLeverage?: number;
  /** Per-swap spending cap last written to the chain registry, in USD (the daily cap is twice this). */
  capUsd?: number;
  /** Unix seconds of the trader's last executed action (for its cooldown). */
  lastActionAt?: number;
  /** HCS-10 gate: connections other agents opened with us. */
  connections?: { id: number; topic: string; account: string; inboundTopic: string }[];
  /** Buyer trader: conditional orders waiting for their price. */
  orders?: { side: 'buy' | 'sell'; trigger: number; usd: number; expires: number }[];
  /** Epochs in a row below the reputation floor (research nodes; traders: below the score floor). */
  lowRepEpochs?: number;
  // ---- evolution ----
  /** When this generation of the node was born (unix seconds) and in which epoch: probation counts from here. */
  bornAt?: number;
  bornEpoch?: number;
  /** Trader cut score: score x exp(30 x return), separate from the allocation rep. */
  score?: number;
  /** Unix seconds of the trader's last executed trade (the idle rule reads it; survives restarts). */
  lastActiveAt?: number;
  /** A reborn researcher's research focus, added to its search query. */
  focus?: string;
}

/** An outside signal seller. `signalUrl` answers 402 with payment requirements, then the signal once paid. */
export interface Peer {
  signalUrl: string;
  /** The only account we will pay for this peer's signals. */
  payTo: string;
  maxHbar: number;
  rep: number;
  /** When we last bought, in epochs (one purchase per peer per epoch). */
  lastEpoch?: number;
  /** The newest outside forecast we hold and which epoch it is for. */
  last?: { epoch: number; paidTx: string };
}

export interface Tree {
  root: string;
  nodes: Record<string, AgentNode>;
  commonsTopic: string;
  epoch: number;
  budget: number;
  /** The stack each live team was spawned from (runtime reads block ids, params, prompt, maxTrade). */
  stacks?: Record<string, Stack>;
  /** v2: tree-wide risk factor held by the warden. */
  risk?: { rho: number; cleanEpochs: number };
  /** Oracle prices at the last epoch, to score forecasts against the move. */
  lastPrices?: Partial<Record<'ETH' | 'HBAR', number>>;
  /** Outside agents we may buy signals from, with the most we will pay and our track record of them. */
  peers?: Record<string, Peer>;
  /** v2: spec of every desk (job) the user selected. */
  desks?: Record<string, unknown>;
}
