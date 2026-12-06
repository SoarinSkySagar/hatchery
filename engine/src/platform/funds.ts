import type { PrivateKey } from '@hashgraph/sdk';
import type { Hex } from 'viem';
import { longZeroAddress } from '../evm/venues';
import type { Tree } from '../tree/types';
import type { User } from './registry';

/**
 * The deposit model (v3): a user funds their tree by sending tUSD and HBAR to their root agent's account; the epoch
 * hands the root's free tUSD to the traders, the root pays its traders' fee HBAR, and the owner can withdraw what is
 * still free. Everything that touches a chain goes through the ports below, so tests use fakes.
 */

/** Hedera Testnet's EVM chain id (the JSON-RPC relay MetaMask uses). */
export const HEDERA_CHAIN_ID = 296;
/** HBAR the root always keeps for its own fees: top-ups and withdrawals never take it below this. */
export const ROOT_HBAR_RESERVE = 1;
/** A user's Hedera trader under this much HBAR is topped up by the root to USER_FEE_TARGET. */
export const USER_FEE_MIN = 1;
export const USER_FEE_TARGET = 2;

/** HBAR on Hedera, signed by the sender's key. */
export interface HbarPort {
  /** HBAR held by an account. */
  balance(accountId: string): Promise<number>;
  /** Send `hbar` from `from` (signed by `key`, which also pays the fee) to an account id or an EVM address (alias). */
  transfer(from: string, key: PrivateKey, to: string, hbar: number): Promise<string>;
}

export interface TopUpResult {
  /** HBAR sent (0 when the account had enough, or when skipped). */
  sent: number;
  txId?: string;
  /** Set when the sender holds too little: the account was not topped up. */
  skipped?: 'sender-low';
  senderHbar?: number;
}

const hbar8 = (n: number) => Math.ceil(n * 1e8) / 1e8;

/**
 * Keep `to` able to pay fees: under `min` HBAR it gets topped up to `target`, paid by `from` (signed by `fromKey`).
 * When that would leave `from` under `reserve`, nothing is sent (`skipped`): the caller logs it and the tree waits for a
 * deposit. Transfer errors are thrown.
 */
export async function topUpFrom(port: HbarPort, from: string, fromKey: PrivateKey, to: string, min: number, target: number, reserve = ROOT_HBAR_RESERVE): Promise<TopUpResult> {
  const have = await port.balance(to);
  if (have >= min) return { sent: 0 };
  const add = hbar8(target - have);
  const senderHbar = await port.balance(from);
  if (senderHbar - add < reserve) return { sent: 0, skipped: 'sender-low', senderHbar };
  const txId = await port.transfer(from, fromKey, to, add);
  return { sent: add, txId };
}

/**
 * The epoch's `fuel` for a user tree: the user's root tops its traders up (USER_FEE_MIN -> USER_FEE_TARGET). It never
 * throws (a throw would skip the trader's money step): a root too low on HBAR, or a failed transfer, is logged as a
 * finding.
 */
export function userFuel(port: HbarPort, root: { name: string; accountId: string; key: PrivateKey }, log: (data: Record<string, unknown>) => Promise<unknown>, o: { min?: number; target?: number; reserve?: number } = {}) {
  return async (account: string): Promise<TopUpResult | null> => {
    try {
      const r = await topUpFrom(port, root.accountId, root.key, account, o.min ?? USER_FEE_MIN, o.target ?? USER_FEE_TARGET, o.reserve ?? ROOT_HBAR_RESERVE);
      if (r.skipped) await log({ check: 'fee-top-up-skipped', trader: account, rootHbar: r.senderHbar, note: 'the root holds too little HBAR; deposit HBAR to it' });
      return r;
    } catch (e) {
      await log({ check: 'fee-top-up-failed', trader: account, error: String(e).slice(0, 160) }).catch(() => undefined);
      return null;
    }
  };
}

// ---- balances ----

/** Reads on Hedera EVM (tUSD) and the mirror node (HBAR), in whole units. */
export interface FundsChain {
  /** tUSD held by an address. */
  tusd(address: Hex): Promise<number>;
  /** tUSD `owner` still lets `spender` pull. */
  allowance(owner: Hex, spender: Hex): Promise<number>;
  /** HBAR held by a Hedera account. */
  hbar(accountId: string): Promise<number>;
}

/** `GET /api/u/:username/funds`. */
export interface Funds {
  rootAccountId: string;
  /** The root's long-zero address: what MetaMask on Hedera sends tUSD and HBAR to. */
  rootEvmAddress: Hex;
  tusd: {
    /** The root's balance minus what it has allowed its traders: handed out at the next epoch, or withdrawable. */
    free: number;
    /** Allowances the root has outstanding to its traders (not drawn yet). */
    allocated: number;
    /** tUSD the traders hold (drawn). */
    inTraders: number;
  };
  hbar: { root: number };
  /** The tUSD contract on Hedera EVM. */
  tokenAddress: Hex;
  chainId: number;
}

/** The on-chain addresses of a tree's Hedera traders (any not pruned: a stopped one may still hold an allowance). */
export function hederaTraders(tree: Tree | null | undefined): Hex[] {
  if (!tree) return [];
  return Object.values(tree.nodes)
    .filter((n) => n.role === 'trader' && (n.venue ?? 'hedera') === 'hedera' && n.status !== 'pruned')
    .map((n) => n.evmAddress);
}

const cents = (n: number) => Math.round(n * 100) / 100;
const floorCents = (n: number) => Math.floor(n * 100 + 1e-6) / 100;

/** The root's tUSD balance and the allowances it has outstanding to `traders`. */
async function rootTusd(chain: FundsChain, root: Hex, traders: Hex[]) {
  const [balance, allowances] = await Promise.all([chain.tusd(root), Promise.all(traders.map((t) => chain.allowance(root, t)))]);
  return { balance, allocated: allowances.reduce((a, b) => a + b, 0) };
}

/** The epoch's `rootFreeUsd` for a user tree: the root's tUSD minus its outstanding allowances, never below 0. */
export const rootFreeUsd = (chain: FundsChain, rootAccountId: string, traders: () => Hex[]) => async (): Promise<number> => {
  const { balance, allocated } = await rootTusd(chain, longZeroAddress(rootAccountId), traders());
  return Math.max(0, balance - allocated);
};

export async function readFunds(chain: FundsChain, rootAccountId: string, traders: Hex[], tokenAddress: Hex): Promise<Funds> {
  const root = longZeroAddress(rootAccountId);
  const [{ balance, allocated }, held, hbar] = await Promise.all([
    rootTusd(chain, root, traders),
    Promise.all(traders.map((t) => chain.tusd(t))),
    chain.hbar(rootAccountId),
  ]);
  return {
    rootAccountId,
    rootEvmAddress: root,
    tusd: { free: floorCents(Math.max(0, balance - allocated)), allocated: cents(allocated), inTraders: cents(held.reduce((a, b) => a + b, 0)) },
    hbar: { root: Math.floor(hbar * 1e4) / 1e4 },
    tokenAddress,
    chainId: HEDERA_CHAIN_ID,
  };
}

// ---- the service behind the API ----

export type WithdrawAsset = 'tusd' | 'hbar';

export interface FundsDeps {
  chain: FundsChain;
  hbar: HbarPort;
  /** ERC-20 transfer of tUSD from the root (signed by its key through the Hedera SDK); resolves to the tx id. */
  sendTusd(root: { accountId: string; key: PrivateKey }, to: Hex, usd: number): Promise<string>;
  tokenAddress: Hex;
  /** The user's tree (for its traders' addresses). */
  treeOf(user: User): Tree | null;
  /** The user's root key (from the user's key store). */
  rootKey(user: User): PrivateKey;
  /** Journal an entry of the user's tree (the platform posts it through the user's engine when it runs). */
  record?(user: User, entry: { kind: 'intervention'; data: Record<string, unknown>; txId: string }): Promise<void>;
  /** Balances are cached this long per user (default 10 s). */
  cacheMs?: number;
  /** Milliseconds. */
  now?: () => number;
  log?: (line: string) => void;
}

export interface FundsService {
  /** null when the user has no root account yet. */
  funds(user: User): Promise<Funds | null>;
  withdraw(user: User, req: { asset?: unknown; amount?: unknown }): Promise<{ code: number; body: unknown }>;
}

/**
 * Where a withdrawal goes: the owner's own wallet. tUSD is an ERC-20 on Hedera EVM, so it goes to the owner's EVM
 * address for both kinds (for a `hedera` owner that is the address MetaMask signs with, the account's alias, so
 * MetaMask sees it). HBAR goes to the `hedera` owner's account id, or to the `evm` owner's address (Hedera accepts an
 * EVM address as an alias).
 */
export function withdrawDestination(owner: User['owner'], asset: WithdrawAsset): string {
  if (asset === 'hbar' && owner.kind === 'hedera' && owner.accountId) return owner.accountId;
  return owner.address;
}

const fmt = (n: number) => String(Number(n.toFixed(Math.abs(n) >= 1 ? 4 : 8)));

export function fundsService(deps: FundsDeps): FundsService {
  const now = deps.now ?? Date.now;
  const cacheMs = deps.cacheMs ?? 10_000;
  const cache = new Map<string, { at: number; funds: Funds }>();

  const fresh = async (user: User): Promise<Funds> => {
    const f = await readFunds(deps.chain, user.rootAccountId!, hederaTraders(deps.treeOf(user)), deps.tokenAddress);
    cache.set(user.username, { at: now(), funds: f });
    return f;
  };

  return {
    async funds(user) {
      if (!user.rootAccountId) return null;
      const c = cache.get(user.username);
      if (c && now() - c.at < cacheMs) return c.funds;
      return fresh(user);
    },

    async withdraw(user, req) {
      const asset = req.asset;
      if (asset !== 'tusd' && asset !== 'hbar') return { code: 400, body: { error: "asset must be 'tusd' or 'hbar'" } };
      const amount = typeof req.amount === 'string' && req.amount.trim() !== '' ? Number(req.amount) : req.amount;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return { code: 400, body: { error: 'amount must be a positive number' } };
      if (!user.rootAccountId) return { code: 409, body: { error: 'your root agent has no account yet; finish signing up first' } };
      let f: Funds;
      try {
        f = await fresh(user); // never a cached balance for a withdrawal
      } catch (e) {
        deps.log?.(`[withdraw] ${user.username}: balance read failed: ${String((e as Error)?.message ?? e)}`);
        return { code: 502, body: { error: 'could not read your root agent\'s balance; try again in a minute' } };
      }
      const max = asset === 'tusd' ? f.tusd.free : Math.max(0, Math.floor((f.hbar.root - ROOT_HBAR_RESERVE) * 1e8) / 1e8);
      if (amount > max) {
        const error = asset === 'tusd'
          ? `you can withdraw up to ${fmt(max)} tUSD now: that is your root agent's free balance (${fmt(f.tusd.allocated)} tUSD is allocated to your traders and comes back to the root as their share shrinks)`
          : `you can withdraw up to ${fmt(max)} HBAR now: your root agent keeps ${ROOT_HBAR_RESERVE} HBAR for its fees (it holds ${fmt(f.hbar.root)})`;
        return { code: 400, body: { error } };
      }
      const to = withdrawDestination(user.owner, asset);
      const root = { accountId: user.rootAccountId, key: deps.rootKey(user) };
      let txId: string;
      try {
        txId = asset === 'tusd' ? await deps.sendTusd(root, to as Hex, amount) : await deps.hbar.transfer(root.accountId, root.key, to, amount);
      } catch (e) {
        deps.log?.(`[withdraw] ${user.username}: ${asset} transfer failed: ${String((e as Error)?.stack ?? e)}`);
        return { code: 502, body: { error: 'the transfer failed; nothing was sent. Try again in a minute' } };
      }
      cache.delete(user.username);
      deps.log?.(`[withdraw] ${user.username}: ${amount} ${asset} to ${to} (${txId})`);
      try {
        await deps.record?.(user, { kind: 'intervention', data: { action: 'withdraw', asset, amount, to, txId }, txId });
      } catch (e) {
        deps.log?.(`[withdraw] ${user.username}: journal entry failed: ${String((e as Error)?.message ?? e)}`);
      }
      return { code: 200, body: { asset, amount, to, txId } };
    },
  };
}
