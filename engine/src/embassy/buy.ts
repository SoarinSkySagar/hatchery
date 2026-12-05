import { z } from 'zod';
import { EmbassyCommand, EmbassyReport, Forecast } from '../messages/schema';
import type { EngineCtx } from '../tree/ports';
import type { Peer } from '../tree/types';

/**
 * Buying outside signals, split across three embassy children that never talk to each other directly:
 *  - scout reads the outside world (and is the ONLY agent that touches outside text, through strict schemas),
 *  - purse is the ONLY one that moves money, and re-checks every order itself,
 *  - embassy (their parent) decides, and tells each what to do on its commands topic.
 * Everything between them is numbers and ids.
 */
export interface BuyDeps {
  ctx: EngineCtx;
  /** Last HCS sequence read, per agent and topic. */
  cursors: Map<string, number>;
  fetch: typeof fetch;
  epoch(): number;
}

const now = () => Math.floor(Date.now() / 1000);
const TINYBARS = 1e8;

async function readNew(d: BuyDeps, agent: string, topic: string) {
  const k = `${agent}|${topic}`;
  const msgs = await d.ctx.hedera.readMessages(topic, d.cursors.get(k) ?? 0);
  if (msgs.length) d.cursors.set(k, msgs[msgs.length - 1]!.seq);
  return msgs;
}

function nodes(d: BuyDeps) {
  const tree = d.ctx.store.load()!;
  const emb = tree.nodes[`embassy.${tree.root}`];
  if (!emb?.topics.commands || !emb.topics.reports) throw new Error('embassy not spawned');
  const child = (l: string) => tree.nodes[`${l}.${emb.name}`]!;
  return { tree, emb, scout: child('scout'), purse: child('purse') };
}

async function report(d: BuyDeps, from: 'scout' | 'purse', msg: EmbassyReport) {
  const { emb, scout, purse } = nodes(d);
  const n = from === 'scout' ? scout : purse;
  await d.ctx.hedera.postMessage(emb.topics.reports!, d.ctx.store.keys.get(n.name), msg);
}

/** The embassy decides. It never talks to outsiders and never moves money. */
export async function embassyTick(d: BuyDeps): Promise<void> {
  const { tree, emb, purse } = nodes(d);
  const key = d.ctx.store.keys.get(emb.name);
  const cmd = (c: EmbassyCommand) => d.ctx.hedera.postMessage(emb.topics.commands!, key, c);
  const logTo = (kind: 'refused' | 'report' | 'finding', data: unknown) => d.ctx.log({ agent: emb.name, kind, data, ts: now() });
  const peers = () => d.ctx.store.load()!.peers ?? {};
  const save = (f: (p: Record<string, Peer>) => void) => {
    const t = d.ctx.store.load()!;
    t.peers ??= {};
    f(t.peers);
    d.ctx.store.save(t);
  };

  for (const m of await readNew(d, emb.name, emb.topics.reports!)) {
    const r = EmbassyReport.safeParse(m.json);
    if (!r.success) continue;
    const peer = peers()[r.data.peer];
    if (!peer) continue;
    switch (r.data.kind) {
      case 'offer': {
        // Only the allowlisted payee, within the price cap and the purse's allowance
        const hbar = r.data.tinybars / TINYBARS;
        const left = await d.ctx.hedera.remainingAllowance(d.ctx.rootAccountId, purse.hederaAccountId);
        if (r.data.payTo !== peer.payTo) await logTo('refused', { reason: 'payee-not-allowlisted', peer: r.data.peer });
        else if (hbar > peer.maxHbar) await logTo('refused', { reason: 'above-price-cap', peer: r.data.peer, hbar });
        else if (hbar > left) await logTo('refused', { reason: 'purse-allowance-too-low', peer: r.data.peer, left });
        else await cmd({ kind: 'pay', peer: r.data.peer, payTo: r.data.payTo, tinybars: r.data.tinybars, memo: r.data.memo });
        break;
      }
      case 'paid': {
        const paid = r.data;
        await cmd({ kind: 'collect', peer: paid.peer, txId: paid.txId, memo: paid.memo });
        save((p) => { p[paid.peer]!.last = { epoch: d.epoch(), paidTx: paid.txId }; });
        break;
      }
      case 'outside-forecast':
        await logTo('report', { peer: r.data.peer, direction: r.data.forecast.direction, confidence: r.data.forecast.confidence, asset: r.data.forecast.asset });
        break;
      case 'purchase-failed':
        await logTo('refused', { reason: `purchase-failed-${r.data.step}`, peer: r.data.peer, why: r.data.reason });
        // A failure before anything was paid may be retried on the next tick; after payment it never pays twice
        if (r.data.step !== 'collect') { const id = r.data.peer; save((p) => { delete p[id]!.lastEpoch; }); }
        break;
    }
  }

  // One purchase per peer per epoch
  const epoch = d.epoch();
  for (const [id, p] of Object.entries(tree.peers ?? {})) {
    if (peers()[id]?.lastEpoch === epoch) continue;
    save((all) => { all[id]!.lastEpoch = epoch; });
    await cmd({ kind: 'fetch-offer', peer: id });
    void p;
  }
}

const accountId = z.string().regex(/^0\.0\.\d{1,10}$/);
const nonce = z.string().regex(/^[a-z0-9]{12}$/);
/** Outside 402 body: we read three fields and nothing else; everything must be a valid id or number. */
const Offer402 = z.object({
  accepts: z.array(z.object({
    payTo: accountId,
    maxAmountRequired: z.string().regex(/^\d{1,12}$/),
    extra: z.object({ memo: nonce }).passthrough(),
  }).passthrough()).min(1),
}).passthrough();

/** The scout: reads the outside world, validates strictly, reports numbers up. */
export async function scoutTick(d: BuyDeps): Promise<void> {
  const { tree, emb, scout } = nodes(d);
  for (const m of await readNew(d, scout.name, emb.topics.commands!)) {
    const c = EmbassyCommand.safeParse(m.json);
    if (!c.success) continue;
    const peer = tree.peers?.[c.data.peer];
    if (!peer) continue;
    if (c.data.kind === 'fetch-offer') {
      try {
        const res = await d.fetch(peer.signalUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
        if (res.status !== 402) throw new Error('not a 402');
        const o = Offer402.parse(await res.json()).accepts[0]!;
        await report(d, 'scout', { kind: 'offer', peer: c.data.peer, payTo: o.payTo, tinybars: Number(o.maxAmountRequired), memo: o.extra.memo });
      } catch {
        await report(d, 'scout', { kind: 'purchase-failed', peer: c.data.peer, step: 'offer', reason: 'bad or missing offer' });
      }
    } else if (c.data.kind === 'collect') {
      try {
        const header = Buffer.from(JSON.stringify({ txId: c.data.txId, nonce: c.data.memo })).toString('base64');
        const res = await d.fetch(peer.signalUrl, { headers: { accept: 'application/json', 'x-payment': header }, signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error(String(res.status));
        const f = Forecast.parse(await res.json()); // strict: any extra field or free text fails
        // Identity, time and epoch are ours to set, never the seller's to claim
        await report(d, 'scout', { kind: 'outside-forecast', peer: c.data.peer, forecast: { ...f, by: `peer:${c.data.peer}`, epoch: d.epoch(), ts: now() } });
      } catch {
        await report(d, 'scout', { kind: 'purchase-failed', peer: c.data.peer, step: 'collect', reason: 'bad or missing signal' });
      }
    }
  }
}

/** The purse: the only agent that pays. It reads no outside text and re-checks every order against the allowlist. */
export async function purseTick(d: BuyDeps): Promise<void> {
  const { tree, emb, purse } = nodes(d);
  for (const m of await readNew(d, purse.name, emb.topics.commands!)) {
    const c = EmbassyCommand.safeParse(m.json);
    if (!c.success || c.data.kind !== 'pay') continue;
    const peer = tree.peers?.[c.data.peer];
    const refuse = (reason: string) => d.ctx.log({ agent: purse.name, kind: 'refused', data: { reason, peer: c.data.peer }, ts: now() });
    if (!peer) { await refuse('unknown-peer'); continue; }
    if (c.data.payTo !== peer.payTo) { await refuse('payee-not-allowlisted'); continue; }
    if (c.data.tinybars > peer.maxHbar * TINYBARS) { await refuse('above-price-cap'); continue; }
    if (c.data.tinybars / TINYBARS > (await d.ctx.hedera.remainingAllowance(d.ctx.rootAccountId, purse.hederaAccountId))) { await refuse('allowance-too-low'); continue; }
    try {
      const txId = await d.ctx.hedera.payApproved(d.ctx.rootAccountId, purse.hederaAccountId, d.ctx.store.keys.get(purse.name), c.data.payTo, c.data.tinybars, c.data.memo);
      await d.ctx.log({ agent: purse.name, kind: 'action', data: { paid: c.data.tinybars, peer: c.data.peer }, txId, ts: now() });
      await report(d, 'purse', { kind: 'paid', peer: c.data.peer, txId, memo: c.data.memo });
    } catch {
      await report(d, 'purse', { kind: 'purchase-failed', peer: c.data.peer, step: 'pay', reason: 'payment failed' });
    }
  }
}
