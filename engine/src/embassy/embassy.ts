import { randomBytes } from 'node:crypto';
import { Forecast } from '../messages/schema';
import type { Journal } from '../proofs/journal';
import type { TreeStore } from '../tree/store';

/** SDK ids look like 0.0.9@1700000000.123456789; the mirror node wants 0.0.9-1700000000-123456789. */
export const toMirrorTxId = (id: string) => id.replace(/^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/, '$1-$2-$3');

export interface MirrorTx {
  result: string;
  /** consensus time, seconds */
  ts: number;
  memo: string;
  transfers: { account: string; amount: number }[];
}

export interface EmbassyOpts {
  store: TreeStore;
  journal: Journal;
  apiUrl: string;
  rootAccountId: string;
  ensName: string;
  /** Price of one signal in tinybars (1 HBAR = 1e8). */
  priceTinybars: number;
  readRecent(topic: string, n: number): Promise<{ seq: number; json: unknown; ts: string }[]>;
  mirrorTx(mirrorId: string): Promise<MirrorTx | null>;
  now(): number;
  quote?(asset: 'ETH' | 'HBAR'): Promise<{ asset: string; price: number; stale: boolean }>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Rpc { jsonrpc: string; id: unknown; result: any; error: any }
const rpcError = (id: unknown, code: number, message: string, data?: unknown): Rpc => ({ jsonrpc: '2.0', id: id ?? null, result: undefined, error: { code, message, ...(data ? { data } : {}) } });
const rpcResult = (id: unknown, data: unknown): Rpc => ({ jsonrpc: '2.0', id: id ?? null, error: undefined, result: { kind: 'message', role: 'agent', parts: [{ kind: 'data', data }] } });
const PAYMENT_MAX_AGE = 600;

/**
 * The outside door (spec 9). It answers a fixed list of structured requests from read-only data and verifies payments
 * on the Hedera mirror node. It holds no keys and writes nothing, so nothing a caller sends can reach an agent that
 * moves money. Free text is refused, never interpreted.
 */
export class Embassy {
  private pending = new Map<string, { desk: string; at: number }>();
  private used = new Set<string>();
  constructor(private o: EmbassyOpts) {}

  card() {
    const o = this.o;
    return {
      name: o.ensName,
      description: 'Hatchery embassy: price quotes, open limit orders and paid research signals from a governed agent tree.',
      url: `${o.apiUrl}/a2a`,
      version: '1.0.0',
      protocolVersion: '0.3.0',
      capabilities: { streaming: false },
      defaultInputModes: ['application/json'],
      defaultOutputModes: ['application/json'],
      skills: [
        { id: 'quote', name: 'Quote', description: 'Oracle and pool price for ETH or HBAR. Free.', tags: ['market'], examples: [{ skill: 'quote', asset: 'HBAR' }] },
        { id: 'list-orders', name: 'Open orders', description: 'Conditional orders our buyer traders are waiting to fill. Free.', tags: ['orders'], examples: [{ skill: 'list-orders', desk: 'hbar-desk' }] },
        { id: 'get-signal', name: 'Research signal', description: `A desk's latest merged forecast with a Merkle leaf id. Costs ${o.priceTinybars / 1e8} HBAR.`, tags: ['signal', 'paid'], examples: [{ skill: 'get-signal', desk: 'hbar-desk' }] },
      ],
      payment: { network: 'hedera-testnet', asset: 'HBAR', payTo: o.rootAccountId, priceTinybars: o.priceTinybars, scheme: 'exact-hbar' },
      identity: { ens: o.ensName, registry: 'eip155:11155111:0x8004A818BFB912233c491871b3d84c89A494BD9e' },
    };
  }

  /** The payment requirements for one signal (HTTP 402 body / A2A error data). The nonce goes in the transfer memo. */
  requirements(desk: string) {
    const nonce = randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(12, '0').slice(0, 12);
    // Unpaid requests must not grow memory without bound: drop expired nonces, cap the rest
    for (const [k, v] of this.pending) if (this.o.now() - v.at > PAYMENT_MAX_AGE) this.pending.delete(k);
    if (this.pending.size >= 1000) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(nonce, { desk, at: this.o.now() });
    return {
      x402Version: 1,
      accepts: [{
        scheme: 'exact-hbar', network: 'hedera-testnet', maxAmountRequired: String(this.o.priceTinybars), payTo: this.o.rootAccountId,
        resource: `${this.o.apiUrl}/signals/${desk}`, description: `Research signal for ${desk}`, mimeType: 'application/json', maxTimeoutSeconds: PAYMENT_MAX_AGE, nonce,
        extra: { memo: nonce },
      }],
    };
  }

  /** Throws a short message on any problem; each nonce and transaction works once. */
  private async verifyPayment(desk: string, txId: string, nonce: string): Promise<void> {
    const p = this.pending.get(nonce);
    if (!p || p.desk !== desk || this.o.now() - p.at > PAYMENT_MAX_AGE) throw new Error('unknown nonce');
    if (this.used.has(txId)) throw new Error('payment already used');
    const tx = await this.o.mirrorTx(toMirrorTxId(txId));
    if (!tx || tx.result !== 'SUCCESS') throw new Error('payment not found');
    if (this.o.now() - tx.ts > PAYMENT_MAX_AGE) throw new Error('payment is too old');
    if (tx.memo !== nonce) throw new Error('memo does not match');
    const paid = tx.transfers.filter((t) => t.account === this.o.rootAccountId && t.amount > 0).reduce((s, t) => s + t.amount, 0);
    if (paid < this.o.priceTinybars) throw new Error('payment too small');
    this.used.add(txId);
    this.pending.delete(nonce);
  }

  private async signal(desk: string) {
    const tree = this.o.store.load();
    const d = tree?.nodes[`${desk}.${tree.root}`];
    if (!tree || !d || d.role !== 'desk' || !d.topics.reports) return null;
    let latest: Forecast | null = null;
    for (const m of await this.o.readRecent(d.topics.reports, 10)) {
      const f = Forecast.safeParse(m.json);
      if (f.success) { latest = f.data; break; } // newest first
    }
    // The newest brief this desk journaled is the leaf that proves the signal was published
    let leafId: string | null = null;
    for (const e of [...this.o.journal.epochs()].reverse()) {
      const entries = await this.o.journal.readEpoch(e);
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.agent === d.name && entries[i]!.kind === 'brief') { leafId = `e${e}-${i}`; break; }
      if (leafId) break;
    }
    return { desk, forecast: latest, leafId, rho: tree.risk?.rho ?? 1, epoch: tree.epoch };
  }

  /** Paid HTTP flow: returns the signal, or the 402 requirements, or null for an unknown desk. */
  async paidSignal(desk: string, payment?: { txId: string; nonce: string }): Promise<{ status: 200 | 402 | 404 | 400; body: unknown }> {
    const sig = await this.signal(desk);
    if (!sig) return { status: 404, body: { error: 'unknown desk' } };
    if (!payment) return { status: 402, body: this.requirements(desk) };
    try {
      await this.verifyPayment(desk, payment.txId, payment.nonce);
    } catch (e) {
      return { status: 400, body: { error: (e as Error).message } };
    }
    return { status: 200, body: sig };
  }

  async handle(body: unknown): Promise<Rpc> {
    const req = (body ?? {}) as { jsonrpc?: string; id?: unknown; method?: string; params?: { message?: { parts?: { kind?: string; data?: Record<string, unknown> }[] } } };
    if (req.method !== 'message/send') return rpcError(req.id, -32601, 'method not found');
    const parts = req.params?.message?.parts ?? [];
    const data = parts.find((p) => p.kind === 'data')?.data;
    if (!data || typeof data !== 'object') return rpcError(req.id, -32602, 'structured requests only');
    switch (data.skill) {
      case 'quote': {
        const asset = data.asset === 'ETH' ? 'ETH' : data.asset === 'HBAR' ? 'HBAR' : null;
        if (!asset || !this.o.quote) return rpcError(req.id, -32602, 'asset must be ETH or HBAR');
        return rpcResult(req.id, await this.o.quote(asset));
      }
      case 'list-orders': {
        const tree = this.o.store.load();
        const orders = Object.values(tree?.nodes ?? {}).filter((n) => n.instrument === 'buyer' && n.status === 'active').flatMap((n) => (n.orders ?? []).map((o) => ({ desk: n.team, ...o })));
        return rpcResult(req.id, { orders });
      }
      case 'get-signal': {
        const desk = typeof data.desk === 'string' && /^[a-z0-9-]{1,32}$/.test(data.desk) ? data.desk : null;
        if (!desk) return rpcError(req.id, -32602, 'desk must be a desk label');
        const pay = data.payment as { txId?: unknown; nonce?: unknown } | undefined;
        const r = await this.paidSignal(desk, typeof pay?.txId === 'string' && typeof pay?.nonce === 'string' ? { txId: pay.txId, nonce: pay.nonce } : undefined);
        if (r.status === 402) return rpcError(req.id, -32001, 'payment required', r.body);
        if (r.status === 404) return rpcError(req.id, -32602, 'unknown desk');
        if (r.status === 400) return rpcError(req.id, -32002, (r.body as { error: string }).error);
        return rpcResult(req.id, r.body);
      }
      default:
        return rpcError(req.id, -32602, 'unknown skill');
    }
  }
}

/** Look a transaction up on the Hedera mirror node (id in mirror format, 0.0.x-secs-nanos). */
export async function mirrorTxLookup(id: string): Promise<MirrorTx | null> {
  const r = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/transactions/${id}`);
  if (!r.ok) return null;
  const t = ((await r.json()) as { transactions?: { result: string; consensus_timestamp: string; memo_base64: string; transfers: { account: string; amount: number }[] }[] }).transactions?.[0];
  return t ? { result: t.result, ts: Number(t.consensus_timestamp.split('.')[0]), memo: Buffer.from(t.memo_base64 ?? '', 'base64').toString(), transfers: t.transfers } : null;
}
