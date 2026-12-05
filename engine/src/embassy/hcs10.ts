import { KeyList, PublicKey } from '@hashgraph/sdk';
import type { EngineCtx } from '../tree/ports';
import type { Embassy } from './embassy';

/** Topic memos exactly as HCS-10 prescribes (ttl 60 is the usual default). */
export function hcs10Memo(type: 'inbound' | 'outbound' | 'connection', p: { accountId?: string; inboundTopicId?: string; connectionId?: number } = {}): string {
  if (type === 'inbound') return `hcs-10:0:60:0:${p.accountId}`;
  if (type === 'outbound') return 'hcs-10:0:60:1';
  return `hcs-10:1:60:2:${p.inboundTopicId}:${p.connectionId}`;
}

/** An HCS-10 operator id is "<topicId>@<accountId>". Anything else is not an operator id. */
export function parseOperatorId(s: unknown): { topic: string; account: string } | null {
  const m = typeof s === 'string' ? /^(0\.0\.\d{1,10})@(0\.0\.\d{1,10})$/.exec(s) : null;
  return m ? { topic: m[1]!, account: m[2]! } : null;
}

export interface Hcs10Deps {
  ctx: EngineCtx;
  embassy: Embassy;
  cursors: Map<string, number>;
  /** The account's public key from the mirror node, or null if it cannot be resolved (then the request is ignored). */
  accountKey(accountId: string): Promise<PublicKey | null>;
}

const MAX_CONNECTIONS = 50;
const parseJson = (s: unknown): unknown => {
  try {
    return typeof s === 'string' ? JSON.parse(s) : s;
  } catch {
    return undefined;
  }
};

/**
 * The embassy gate speaks HCS-10 (OpenConvAI): a public inbound topic for connection requests, an outbound topic that
 * records what the gate did, and a private connection topic per requester. On a connection topic it answers only
 * structured requests, through the same read-only Embassy as the A2A door, so nothing said here reaches an agent that
 * holds money.
 */
export class Hcs10Gate {
  constructor(private d: Hcs10Deps) {}

  private gate() {
    const tree = this.d.ctx.store.load()!;
    const n = tree.nodes[`gate.embassy.${tree.root}`];
    if (!n) throw new Error('embassy gate not spawned');
    return { tree, n, key: this.d.ctx.store.keys.get(n.name) };
  }

  /** Create the inbound and outbound topics once and publish where to find them in ENS. */
  async setup(): Promise<{ inbound: string; outbound: string }> {
    const { tree, n, key } = this.gate();
    if (n.topics.inbound && n.topics.outbound) return { inbound: n.topics.inbound, outbound: n.topics.outbound };
    const { hedera } = this.d.ctx;
    const inbound = n.topics.inbound ?? (await hedera.createTopic(null, hcs10Memo('inbound', { accountId: n.hederaAccountId }))); // open: anyone may ask to connect
    const outbound = n.topics.outbound ?? (await hedera.createTopic(key.publicKey, hcs10Memo('outbound'))); // only the gate writes
    const t = this.d.ctx.store.load()!;
    Object.assign(t.nodes[n.name]!.topics, { inbound, outbound });
    this.d.ctx.store.save(t);
    await this.d.ctx.ens.setRecords(`embassy.${tree.root}`, { text: { 'agent-endpoint[hcs-10]': `${inbound}@${n.hederaAccountId}` } });
    return { inbound, outbound };
  }

  private async read(topic: string) {
    const k = `hcs10|${topic}`;
    const msgs = await this.d.ctx.hedera.readMessages(topic, this.d.cursors.get(k) ?? 0);
    if (msgs.length) this.d.cursors.set(k, msgs[msgs.length - 1]!.seq);
    return msgs;
  }

  /** One round: accept new connection requests, then answer new messages on every connection. */
  async tick(): Promise<void> {
    await this.acceptRequests();
    await this.answerMessages();
  }

  private async acceptRequests() {
    const { n, key } = this.gate();
    if (!n.topics.inbound || !n.topics.outbound) return;
    const { hedera } = this.d.ctx;
    for (const m of await this.read(n.topics.inbound)) {
      const j = parseJson(m.json) as { p?: string; op?: string; operator_id?: unknown } | undefined;
      if (!j || typeof j !== 'object' || j.p !== 'hcs-10' || j.op !== 'connection_request') continue;
      const op = parseOperatorId(j.operator_id);
      if (!op) continue;
      const cur = this.gate().n.connections ?? [];
      if (cur.length >= MAX_CONNECTIONS || cur.some((c) => c.account === op.account && c.inboundTopic === op.topic)) continue;
      const theirKey = await this.d.accountKey(op.account).catch(() => null);
      if (!theirKey) continue; // an account we cannot resolve gets no connection
      const id = cur.length + 1;
      // A connection topic both parties can write to (threshold 1 of the two keys)
      const topic = await hedera.createTopic(new KeyList([key.publicKey, theirKey], 1), hcs10Memo('connection', { inboundTopicId: n.topics.inbound, connectionId: id }), key);
      const t = this.d.ctx.store.load()!;
      (t.nodes[n.name]!.connections ??= []).push({ id, topic, account: op.account, inboundTopic: op.topic });
      this.d.ctx.store.save(t);
      const created = { p: 'hcs-10', op: 'connection_created', connection_topic_id: topic, connected_account_id: op.account, operator_id: `${n.topics.inbound}@${n.hederaAccountId}`, connection_id: id, m: 'Connected. Structured requests only: see our agent card.' };
      await hedera.postMessage(op.topic, null, created).catch(() => undefined); // their inbound is public; if it is not, they can still find the topic below
      await hedera.postMessage(n.topics.outbound, key, created);
    }
  }

  private async answerMessages() {
    const { n, key } = this.gate();
    for (const c of n.connections ?? []) {
      for (const m of await this.read(c.topic)) {
        const j = parseJson(m.json) as { p?: string; op?: string; operator_id?: unknown; data?: unknown } | undefined;
        if (!j || typeof j !== 'object' || j.p !== 'hcs-10' || j.op !== 'message') continue;
        const from = parseOperatorId(j.operator_id);
        if (!from || from.account !== c.account) continue; // only the connected account is answered (our own replies are skipped here too)
        const body = parseJson(j.data);
        const parts = body && typeof body === 'object' && !Array.isArray(body) ? [{ kind: 'data', data: body }] : [{ kind: 'text', text: String(j.data ?? '').slice(0, 200) }];
        const reply = await this.d.embassy.handle({ jsonrpc: '2.0', id: m.seq, method: 'message/send', params: { message: { role: 'user', parts } } });
        await this.d.ctx.hedera.postMessage(c.topic, key, { p: 'hcs-10', op: 'message', operator_id: `${n.topics.outbound}@${n.hederaAccountId}`, data: JSON.stringify(reply), m: 'reply' });
      }
    }
  }
}

/** Public key of an account from the mirror node (single ECDSA or ED25519 keys only). */
export async function mirrorAccountKey(id: string, fetchImpl: typeof fetch = fetch): Promise<PublicKey | null> {
  const r = await fetchImpl(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${id}`);
  if (!r.ok) return null;
  const k = ((await r.json()) as { key?: { _type?: string; key?: string } }).key;
  if (!k?.key) return null;
  return k._type === 'ED25519' ? PublicKey.fromStringED25519(k.key) : k._type === 'ECDSA_SECP256K1' ? PublicKey.fromStringECDSA(k.key) : null;
}
