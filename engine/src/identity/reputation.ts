import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { dbScopeOf } from '../db/install';
import { createPublicClient, createWalletClient, http, nonceManager, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from '../evm/sepoliaFees';
import { withTxRetry } from '../evm/retry';
import { leafHash } from '../proofs/merkle';
import { readFileSync as readAbi } from 'node:fs';

/** ERC-8004 Reputation Registry on Ethereum Sepolia (github.com/erc-8004/erc-8004-contracts). */
export const REPUTATION_REGISTRY = '0x8004B663056A597Dffe9eCcC1965A193B7388713' as const;
const abi = JSON.parse(readAbi(new URL('../../abi/ReputationRegistry.json', import.meta.url), 'utf8'));

export interface FeedbackPort {
  /** Post one agent's epoch return as feedback. Returns the transaction hash. */
  give(agentId: bigint, name: string, ret: number, epoch: number): Promise<string>;
}

/** Return as a signed fixed-point number with 4 decimals; tags say what and when; the hash lets anyone recompute it. */
export function feedbackArgs(name: string, ret: number, epoch: number, apiUrl: string) {
  const r = Number.isFinite(ret) ? ret : 0;
  return {
    value: BigInt(Math.round(r * 10_000)),
    decimals: 4,
    tag1: 'return',
    tag2: `epoch-${epoch}`,
    endpoint: name,
    uri: `${apiUrl}/api/epochs/${epoch}/root`,
    hash: leafHash({ agent: name, epoch, ret: r }),
  };
}

/** The registry refuses feedback from an agent's owner or operators, so ratings come from a separate key kept here. */
export function ensureRaterKey(path: string): { key: Hex; address: Hex } {
  let key: Hex;
  const db = dbScopeOf(dirname(path)); // database mode: an encrypted secret of the scope, named after the file
  if (db) {
    const name = `file:${basename(path)}`;
    key = (db.state.getSecret(db.scope, name) as Hex | null) ?? generatePrivateKey();
    if (!db.state.hasSecret(db.scope, name)) db.state.setSecret(db.scope, name, key);
  } else if (existsSync(path)) key = readFileSync(path, 'utf8').trim() as Hex;
  else {
    key = generatePrivateKey();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, key + '\n', { mode: 0o600 });
    chmodSync(path, 0o600);
  }
  return { key, address: privateKeyToAccount(key).address };
}

export function createRater(opts: { rpcUrl: string; raterKey: Hex; apiUrl: string }): FeedbackPort {
  const account = privateKeyToAccount(opts.raterKey, { nonceManager });
  const transport = http(opts.rpcUrl);
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  return {
    async give(agentId, name, ret, epoch) {
      const a = feedbackArgs(name, ret, epoch, opts.apiUrl);
      const hash = await withTxRetry(account.address, (o) =>
        wallet.writeContract({ address: REPUTATION_REGISTRY, abi, functionName: 'giveFeedback', args: [agentId, a.value, a.decimals, a.tag1, a.tag2, a.endpoint, a.uri, a.hash], account, chain: sepolia, ...o }));
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success') throw new Error(`feedback reverted ${hash}`);
      return hash;
    },
  };
}

/**
 * Keep the rater funded while the process runs: before a rating, at most once every `everyMs`, run `fund` (one at a
 * time; concurrent ratings share the same check). The rater pays gas for every trader of every tree each epoch, so a
 * top-up only at start ran it dry within an epoch or two and every later rating failed. A failed top-up is logged and
 * the rating is still tried.
 */
export function keepFunded(port: FeedbackPort, fund: () => Promise<unknown>, opts: { everyMs?: number; now?: () => number } = {}): FeedbackPort {
  const everyMs = opts.everyMs ?? 60_000;
  const now = opts.now ?? Date.now;
  let last = -Infinity;
  let pending: Promise<void> | null = null;
  const check = () => {
    if (pending) return pending;
    if (now() - last < everyMs) return Promise.resolve();
    last = now();
    pending = fund()
      .then(() => undefined, (e) => console.error('[rater] top-up failed:', String((e as Error)?.message ?? e).slice(0, 160)))
      .finally(() => { pending = null; });
    return pending;
  };
  return {
    async give(agentId, name, ret, epoch) {
      await check();
      return port.give(agentId, name, ret, epoch);
    },
  };
}

/** Rater gas: top up when under RATER_MIN_WEI, by RATER_TOP_UP_WEI (each rating costs about 0.0001-0.0002 ETH). */
export const RATER_MIN_WEI = 2_000_000_000_000_000n; // 0.002 ETH
export const RATER_TOP_UP_WEI = 5_000_000_000_000_000n; // 0.005 ETH

/** Send the rater some Sepolia ETH for gas when it runs low. */
export async function fundRater(opts: { rpcUrl: string; rootKey: Hex; rater: Hex; minWei?: bigint; topUpWei?: bigint }): Promise<boolean> {
  const transport = http(opts.rpcUrl);
  const pub = createPublicClient({ chain: sepolia, transport });
  if ((await pub.getBalance({ address: opts.rater })) >= (opts.minWei ?? RATER_MIN_WEI)) return false;
  const root = privateKeyToAccount(opts.rootKey, { nonceManager });
  const wallet = createWalletClient({ account: root, chain: sepolia, transport });
  const hash = await withTxRetry(root.address, (o) => wallet.sendTransaction({ to: opts.rater, value: opts.topUpWei ?? RATER_TOP_UP_WEI, account: root, chain: sepolia, ...o }));
  await pub.waitForTransactionReceipt({ hash });
  return true;
}
