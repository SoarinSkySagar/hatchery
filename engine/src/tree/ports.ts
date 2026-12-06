import type { Key, PrivateKey } from '@hashgraph/sdk';
import type { LogEntry } from '../messages/schema';
import type { TreeStore } from './store';
import type { EnsQueue } from './ensQueue';

export interface ChildAccount {
  accountId: string;
  key: PrivateKey;
  evmAddress: `0x${string}`;
}

/** Everything the tree logic needs from Hedera. Tests pass a fake. */
export interface HederaPort {
  createChildAccount(parentKey: PrivateKey, initialHbar: number): Promise<ChildAccount>;
  createTopic(submitKey: Key | null, memo: string, adminKey?: PrivateKey): Promise<string>;
  updateSubmitKey(topicId: string, adminKey: PrivateKey, submitKey: Key): Promise<string>;
  postMessage(topicId: string, signer: PrivateKey | null, msg: unknown): Promise<string>;
  setHbarAllowance(owner: string, ownerKey: PrivateKey, spender: string, hbar: number): Promise<string>;
  sweepHbar(child: string, parentKey: PrivateKey, to: string): Promise<string>;
  drawHbar(owner: string, spender: string, spenderKey: PrivateKey, hbar: number): Promise<string>;
  remainingAllowance(owner: string, spender: string): Promise<number>;
  /** Pay from `owner` through its allowance to `spender`, who signs; the memo carries the invoice nonce. */
  payApproved(owner: string, spender: string, spenderKey: PrivateKey, payTo: string, tinybars: number, memo: string): Promise<string>;
  readMessages(topicId: string, afterSeq: number): Promise<{ seq: number; json: unknown; ts: string }[]>;
  tokenBalances(accountId: string): Promise<{ tokenId: string; balance: number }[]>;
}

export interface EnsPort {
  createSubname(parent: string, label: string, owner: `0x${string}`): Promise<string>;
  setRecords(name: string, rec: { text?: Record<string, string>; addr?: Record<number, `0x${string}`> }): Promise<unknown>;
  removeSubname(name: string, clearTextKeys?: string[]): Promise<unknown>;
  /** True while the name is registered (the ENS queue checks before it registers a name a second time). */
  isRegistered?(name: string): Promise<boolean>;
}

export interface IdentityPort {
  registerAgent(agentURI: string): Promise<bigint>;
  linkEnsName(name: string, agentId: bigint): Promise<unknown>;
  /** The ENSIP-25 text key for an agent id (so prune can clear it). */
  linkKey(agentId: bigint): string;
}

/** Uniswap v4 FleetGuard registry (Task 9). A no-op until the contracts exist. */
export interface FleetCaps {
  /** Max input per swap and per day, in input-token wei (18 decimals). */
  maxPerSwap: bigint;
  maxPerDay: bigint;
}

export interface FleetPort {
  addAgent(address: `0x${string}`, caps: FleetCaps): Promise<unknown>;
  deactivate(address: `0x${string}`): Promise<unknown>;
  /** Change an active agent's caps without re-funding it. */
  setCaps(address: `0x${string}`, caps: FleetCaps): Promise<unknown>;
}

export const noopFleet: FleetPort = { addAgent: async () => undefined, deactivate: async () => undefined, setCaps: async () => undefined };

export interface EngineCtx {
  store: TreeStore;
  hedera: HederaPort;
  ens: EnsPort;
  identity: IdentityPort;
  fleet: FleetPort;
  log(entry: LogEntry): Promise<void>;
  rootName: string;
  rootAccountId: string;
  rootKey: PrivateKey;
  /** Sepolia address that owns every subname (the platform wallet). */
  ensOwner: `0x${string}`;
  apiUrl: string;
  /**
   * v3 user trees: durable agents' names are written in the background through this queue (the user's engine drains
   * it), so signup and desk starts do not wait for Sepolia. Absent (legacy tree, scripts): names are written at once.
   */
  ensQueue?: EnsQueue;
}
