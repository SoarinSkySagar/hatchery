import type { Client, PrivateKey } from '@hashgraph/sdk';
import { createChildAccount, sweepHbar } from '../hedera/accounts';
import { drawHbar, payApproved, remainingAllowance, setHbarAllowance } from '../hedera/allowances';
import { readMessages, tokenBalances } from '../hedera/mirror';
import { createTopic, postMessage, updateSubmitKey } from '../hedera/topics';
import type { EngineCtx, HederaPort } from './ports';
import type { LogEntry } from '../messages/schema';
import type { Journal } from '../proofs/journal';
import { signerNameFor } from './taskNodes';

export function liveHedera(client: Client): HederaPort {
  return {
    createChildAccount: (parentKey, hbar) => createChildAccount(client, parentKey, hbar),
    createTopic: (sk, memo, admin) => createTopic(client, sk, memo, admin),
    updateSubmitKey: (t, admin, sk) => updateSubmitKey(client, t, admin, sk),
    postMessage: (t, signer, msg) => postMessage(client, t, signer, msg),
    setHbarAllowance: (o, ok, s, h) => setHbarAllowance(client, o, ok, s, h),
    sweepHbar: (c, pk, to) => sweepHbar(client, c, pk, to),
    drawHbar,
    remainingAllowance,
    payApproved,
    readMessages,
    tokenBalances,
  };
}

/** Log entries go to the HCS log topic of the agent named in `entry.agent`, signed by that agent's key. */
export function hcsLogger(ctx: Pick<EngineCtx, 'store' | 'hedera' | 'rootKey' | 'rootName'>, journal?: Journal): EngineCtx['log'] {
  return async (entry: LogEntry) => {
    const tree = ctx.store.load();
    const node = tree?.nodes[entry.agent];
    if (!node) return;
    // Task nodes (short-lived researchers and debaters) are signed for by their durable host
    const signer = signerNameFor(tree!, node);
    const key: PrivateKey = signer === ctx.rootName ? ctx.rootKey : ctx.store.keys.get(signer);
    const txId = await ctx.hedera.postMessage(node.topics.log, key, entry);
    // Everything that reaches an HCS log is also a leaf of the open epoch's Merkle tree
    journal?.append(tree!.epoch, { agent: entry.agent, kind: entry.kind, data: entry.data, ts: entry.ts, txId: entry.txId ?? txId });
  };
}
