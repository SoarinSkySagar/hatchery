import type { VenuePort } from '../evm/venues';
import { stopCheck } from '../policy/cppi';
import type { EngineCtx } from '../tree/ports';
import type { AgentNode } from '../tree/types';
import { now } from './common';

export type Venues = Record<'hedera' | 'sepolia', VenuePort>;

/**
 * The risk officer. Enforces each trader's stop-loss and take-profit (spec 6.2). A stop closes the trader for good
 * (positions first, then funds and access) and lowers the tree-wide risk factor rho by 20 %.
 */
export class Warden {
  constructor(private ctx: EngineCtx, private venues: Venues) {}

  private ref(n: AgentNode) {
    return { key: this.ctx.store.keys.get(n.name).toStringRaw(), address: n.evmAddress, account: n.hederaAccountId };
  }

  /** `values`: trader name -> capital in USD right now. Returns who was stopped or banked a profit. */
  async check(values: Record<string, number>): Promise<{ stopped: string[]; tookProfit: string[] }> {
    const out = { stopped: [] as string[], tookProfit: [] as string[] };
    const tree = this.ctx.store.load()!;
    for (const [name, V] of Object.entries(values)) {
      const n = tree.nodes[name];
      // a paused desk's traders stay guarded: the owner's pause stops new trades, never the stop-loss on open positions
      if (!n?.risk || (n.status !== 'active' && n.status !== 'paused')) continue;
      const verdict = stopCheck(n.risk, V);
      if (verdict === 'stop') {
        await this.stop(n);
        out.stopped.push(name);
      } else if (verdict === 'take-profit') {
        // The gain is locked in by raising the baseline (and with it the floor)
        const t = this.ctx.store.load()!;
        t.nodes[name]!.risk!.V0 = V;
        this.ctx.store.save(t);
        out.tookProfit.push(name);
        await this.ctx.log({ agent: tree.root, kind: 'intervention', ts: now(), data: { action: 'take-profit', trader: name, V } });
      }
    }
    return out;
  }

  /** Positions are closed before anything else, so a stop can never strand a leveraged position. */
  private async stop(n: AgentNode) {
    const venue = this.venues[n.venue ?? 'hedera'];
    const ref = this.ref(n);
    const asset = (this.ctx.store.load()!.desks?.[n.team ?? ''] as { asset: 'ETH' | 'HBAR' } | undefined)?.asset ?? 'HBAR';
    if (n.instrument === 'perps' && (await venue.position(n.evmAddress, asset))) await venue.perpClose(ref, asset);
    const val = await venue.value(n.evmAddress);
    const held = asset === 'HBAR' ? (val.parts.hbar ?? 0) : (val.parts.eth ?? 0);
    if (held > 0.01) await venue.spot(ref, 'sell', Math.floor(held * 100) / 100);
    await venue.allow(n.evmAddress, 0);
    await venue.deactivate(n.evmAddress);

    const t = this.ctx.store.load()!;
    t.nodes[n.name]!.status = 'stopped';
    t.risk = { rho: (t.risk?.rho ?? 1) * 0.8, cleanEpochs: 0 };
    this.ctx.store.save(t);
    try {
      await this.ctx.ens.setRecords(n.name, { text: { status: 'stopped' } });
    } catch {
      /* the stop itself already happened on-chain */
    }
    await this.ctx.log({ agent: t.root, kind: 'intervention', ts: now(), data: { action: 'stop-loss', trader: n.name, rho: t.risk.rho } });
  }
}
