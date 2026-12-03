import { createHash } from 'node:crypto';
import type { PrivateKey } from '@hashgraph/sdk';
import { z } from 'zod';
import type { Decision, Report } from '../messages/schema';

/**
 * Jobs are plugins. A block registers an id, a params schema and its behaviour; stacks reference blocks by id.
 * Trading code only ever comes from registered trader blocks, never from a user stack.
 */
export interface BlockSpec {
  id: string;
  params: z.ZodTypeAny;
}

/** Utility blocks read the outside world and produce a validated Report. They never hold money. */
export interface UtilityBlock extends BlockSpec {
  fetch(params: Record<string, unknown>, genome: Record<string, number>): Promise<Report>;
}

export interface TraderCtx {
  owner: string; // root account the allowance is drawn from
  account: string;
  key: PrivateKey;
  params: Record<string, unknown>;
  /** Transaction id of the allowance draw that funded this action (null if amount was 0). */
  drawTx: string | null;
}

/** Trader blocks turn an approved Decision into an on-chain action. */
export interface TraderBlock extends BlockSpec {
  /** Action ids this block can execute ('none' is always allowed). */
  actions: string[];
  execute(d: Decision, ctx: TraderCtx): Promise<string>;
  /** Extra state shown to the LLM (positions, balances ...). */
  state?(ctx: Omit<TraderCtx, 'drawTx'>): Promise<unknown>;
}

export class BlockRegistry {
  private utility = new Map<string, UtilityBlock>();
  private trader = new Map<string, TraderBlock>();

  registerUtility(spec: UtilityBlock): this {
    this.utility.set(spec.id, spec);
    return this;
  }
  registerTrader(spec: TraderBlock): this {
    this.trader.set(spec.id, spec);
    return this;
  }
  utilityBlock(id: string): UtilityBlock | undefined {
    return this.utility.get(id);
  }
  traderBlock(id: string): TraderBlock | undefined {
    return this.trader.get(id);
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

const HttpJsonParams = z.object({
  url: z.string().url().refine((u) => u.startsWith('https://'), 'https only'),
  path: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/),
  kind: z.string().regex(/^[a-z0-9-]{1,32}$/).default('price'),
  subject: z.string().regex(/^[A-Za-z0-9._:/-]{1,64}$/),
});

/** Built-in example blocks: a do-nothing pair, a keyless HTTP number reader, and an allowance-draw trader. */
export function defaultRegistry(): BlockRegistry {
  return new BlockRegistry()
    .registerUtility({
      id: 'noop-utility',
      params: z.object({}).passthrough(),
      fetch: async () => ({ kind: 'noop', subject: 'none', value: 0, confidence: 1, sourceHash: sha256('noop'), ts: now() }),
    })
    .registerUtility({
      id: 'http-json',
      params: HttpJsonParams,
      fetch: async (raw) => {
        const p = HttpJsonParams.parse(raw);
        const res = await fetch(p.url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`http-json ${res.status}`);
        const body = await res.text();
        let v: unknown = JSON.parse(body);
        for (const k of p.path.split('.')) v = (v as Record<string, unknown> | undefined)?.[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`http-json: no number at ${p.path}`);
        return { kind: p.kind, subject: p.subject, value: v, confidence: 1, sourceHash: sha256(body), ts: now() };
      },
    })
    .registerTrader({ id: 'noop-trader', params: z.object({}).passthrough(), actions: [], execute: async () => 'noop' })
    .registerTrader({
      id: 'allowance-draw',
      params: z.object({}).passthrough(),
      actions: ['draw'],
      // The draw itself (an approved transfer from root) is the action; Hedera enforces the allowance.
      execute: async (_d, ctx) => ctx.drawTx ?? 'none',
    });
}
