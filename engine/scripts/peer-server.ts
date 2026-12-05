import { AccountCreateTransaction, Client, Hbar, PrivateKey } from '@hashgraph/sdk';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { readEnv } from '../src/env';
import { createOperator } from '../src/hedera/client';

// A second, independent agent that sells a simple price-momentum signal over the 402 flow (to give our scout something
// to buy). It has its OWN Hedera account and key; nobody in the Hatchery tree controls it.
// usage: tsx scripts/peer-server.ts [port]   -> prints its account id and signal URL
const env = readEnv();
const port = Number(process.argv[2] ?? 8788);
const file = new URL('../../data/peer.json', import.meta.url).pathname;
const PRICE = 5_000_000; // 0.05 HBAR

let acct: { accountId: string; key: string };
if (existsSync(file)) acct = JSON.parse(readFileSync(file, 'utf8'));
else {
  const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
  const key = PrivateKey.generateECDSA();
  const res = await new AccountCreateTransaction().setKeyWithoutAlias(key.publicKey).setInitialBalance(new Hbar(1)).execute(op.client);
  acct = { accountId: (await res.getReceipt(op.client)).accountId!.toString(), key: key.toStringRaw() };
  writeFileSync(file, JSON.stringify(acct), { mode: 0o600 });
  op.client.close();
}
void Client;

const pending = new Map<string, number>();
const used = new Set<string>();
const mirror = async (id: string) => {
  const r = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/transactions/${id.replace(/^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/, '$1-$2-$3')}`);
  return r.ok ? ((await r.json()) as { transactions?: { result: string; consensus_timestamp: string; memo_base64: string; transfers: { account: string; amount: number }[] }[] }).transactions?.[0] : undefined;
};
const momentum = async () => {
  const j = (await (await fetch('https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph&vs_currencies=usd&include_24hr_change=true')).json()) as Record<string, { usd_24h_change?: number }>;
  const ch = j['hedera-hashgraph']?.usd_24h_change ?? 0;
  return { direction: ch >= 0 ? 1 : -1, confidence: Math.min(0.9, 0.5 + Math.abs(ch) / 20) };
};

const app = Fastify();
app.get('/signal', async (req, reply) => {
  const h = req.headers['x-payment'];
  if (typeof h !== 'string') {
    const nonce = randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(12, '0').slice(0, 12);
    pending.set(nonce, Date.now());
    return reply.code(402).send({ x402Version: 1, accepts: [{ scheme: 'exact-hbar', network: 'hedera-testnet', maxAmountRequired: String(PRICE), payTo: acct.accountId, nonce, extra: { memo: nonce }, description: 'momentum signal for HBAR' }] });
  }
  try {
    const { txId, nonce } = JSON.parse(Buffer.from(h, 'base64').toString()) as { txId: string; nonce: string };
    if (!pending.has(nonce) || used.has(txId)) return reply.code(400).send({ error: 'unknown nonce or replay' });
    const tx = await mirror(txId);
    const paid = tx?.transfers.filter((t) => t.account === acct.accountId && t.amount > 0).reduce((s, t) => s + t.amount, 0) ?? 0;
    if (!tx || tx.result !== 'SUCCESS' || Buffer.from(tx.memo_base64, 'base64').toString() !== nonce || paid < PRICE) return reply.code(400).send({ error: 'payment not verified' });
    used.add(txId);
    pending.delete(nonce);
    const m = await momentum();
    return { kind: 'forecast', asset: 'HBAR', direction: m.direction, confidence: m.confidence, horizon: 'epoch', topic: 'momentum', sourceHashes: [], by: 'momentum-peer', epoch: 0, ts: Math.floor(Date.now() / 1000) };
  } catch {
    return reply.code(400).send({ error: 'bad payment header' });
  }
});
await app.listen({ port, host: '127.0.0.1' });
console.log(`peer agent: account ${acct.accountId}, signal at http://127.0.0.1:${port}/signal (price ${PRICE / 1e8} HBAR)`);
