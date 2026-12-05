import { Hbar, TransferTransaction } from '@hashgraph/sdk';
import { readFileSync } from 'node:fs';
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';

// usage: tsx scripts/embassy-setup.ts <peer-signal-url> [peer-id]
// Gives the purse a small HBAR allowance (and gas for its own fees) and allowlists one outside peer.
const url = process.argv[2] ?? 'http://127.0.0.1:8788/signal';
const id = process.argv[3] ?? 'momentum-peer';
const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const peer = JSON.parse(readFileSync(new URL('../../data/peer.json', import.meta.url), 'utf8')) as { accountId: string };
const tree = ctx.store.load()!;
const purse = tree.nodes[`purse.embassy.${ctx.rootName}`]!;
await ctx.hedera.setHbarAllowance(ctx.rootAccountId, ctx.rootKey, purse.hederaAccountId, 2);
const g = await new TransferTransaction().addHbarTransfer(ctx.rootAccountId, new Hbar(-2)).addHbarTransfer(purse.hederaAccountId, new Hbar(2)).execute((await import('../src/hedera/client')).createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!).client);
console.log('purse gas funded', g.transactionId.toString());
tree.peers = { ...(tree.peers ?? {}), [id]: { signalUrl: url, payTo: peer.accountId, maxHbar: 0.1, rep: 1 } };
ctx.store.save(tree);
console.log(`allowlisted ${id}: pays only ${peer.accountId}, at most 0.1 HBAR per signal; purse allowance 2 HBAR`);
ctx.close();
