import type { BlockRegistry } from '../blocks/registry';
import type { Llm } from '../llm/client';
import type { EngineCtx } from '../tree/ports';
import type { AgentNode } from '../tree/types';
import { type AgentDeps } from './common';
import type { VenuePort } from '../evm/venues';
import type { EnsQueue } from '../tree/ensQueue';
import { researchTick } from '../research/researcher';
import { smartTick } from '../research/smart';
import { makeSmartMoney } from '../research/smartMoney';
import { makeWhales } from '../research/whales';
import { embassyTick, purseTick, scoutTick } from '../embassy/buy';
import { deskTick, intelTick, traderV2Tick } from './desk';
import { Elder } from './elder';
import { leadTick } from './lead';
import { traderTick } from './trader';
import { utilityTick } from './utility';

const seconds = (every: string) => Number(every.slice(0, -1)) * { s: 1, m: 60, h: 3600 }[every.slice(-1) as 's' | 'm' | 'h'];

export class Runner {
  readonly deps: AgentDeps;
  private timers: ReturnType<typeof setInterval>[] = [];
  /** Nodes that have a timer (a desk added later never gets a second one). */
  private scheduled = new Set<string>();
  private busy = new Set<string>();
  private elder: Elder;
  /** Seconds a v2 trader waits between actions. */
  cooldownSec = 600;
  /** Hyperliquid smart-money reader shared by every desk's smart-money researcher (its caches are shared too). */
  smart: Parameters<typeof smartTick>[0]['smart'] = makeSmartMoney();
  /** Whale reader shared by every desk's news researcher. */
  whales = makeWhales();

  constructor(ctx: EngineCtx, llm: Llm, registry: BlockRegistry, private venues?: Record<'hedera' | 'sepolia', VenuePort>, private ensQueue?: EnsQueue) {
    this.deps = { ctx, llm, registry, cursors: new Map(), halted: new Map() };
    this.elder = new Elder(ctx);
  }

  /** Run one agent's loop body once. Errors are logged, never thrown into the timer. */
  async tick(name: string): Promise<void> {
    const tree = this.deps.ctx.store.load();
    const node = tree?.nodes[name];
    if (!node || this.busy.has(name)) return;
    // a desk the owner paused: none of its agents research or trade until it is resumed (the warden still guards it)
    if (node.status === 'paused') return;
    // a stopped trader or pruned researcher keeps its timer and is skipped until an epoch rebirths it
    if (this.venues && (node.role === 'trader' || node.role === 'researcher') && node.status !== 'active') return;
    this.busy.add(name);
    try {
      const v2 = this.venues ? { ...this.deps, venues: this.venues, cooldownSec: this.cooldownSec } : null;
      if (v2 && node.role === 'researcher' && (node.source ?? node.topic) === 'smart') await smartTick({ ctx: this.deps.ctx, epoch: tree!.epoch, smart: this.smart }, name);
      else if (v2 && node.role === 'researcher') await researchTick({ ctx: this.deps.ctx, llm: this.deps.llm, epoch: tree!.epoch, ensQueue: this.ensQueue, whales: this.whales }, name);
      else if (v2 && node.role === 'intel') await intelTick(v2, name);
      else if (v2 && node.role === 'desk') await deskTick(v2, name);
      else if (v2 && node.role === 'trader' && node.instrument) await traderV2Tick(v2, name);
      else if (node.role === 'embassy' || node.role === 'scout' || node.role === 'purse') {
        const d = { ctx: this.deps.ctx, cursors: this.deps.cursors, fetch, epoch: () => this.deps.ctx.store.load()!.epoch };
        await (node.role === 'embassy' ? embassyTick(d) : node.role === 'scout' ? scoutTick(d) : purseTick(d));
      } else if (node.role === 'utility') await utilityTick(this.deps, name);
      else if (node.role === 'lead') await leadTick(this.deps, name);
      else if (node.role === 'trader') await traderTick(this.deps, name);
      else if (node.role === 'elder') await this.elder.tick();
    } catch (e) {
      console.error(`[${name}] tick failed:`, String(e).slice(0, 200));
    } finally {
      this.busy.delete(name);
    }
  }

  /** Start a timer per live utility, lead and trader. Utilities follow their stack's `every`; others poll every 15 s. */
  start(onlyTeams?: string[]): void {
    // e.g. leave the old v1 teams alone; nodes without a team (elder, embassy, ...) always run
    this.schedule((n) => !(onlyTeams && n.team && !onlyTeams.includes(n.team)));
  }

  /** Start the timers of a desk spawned while the engine runs (the owner started it from the dashboard). Idempotent. */
  addTeam(team: string): void {
    this.schedule((n) => n.team === team);
  }

  private schedule(pick: (n: AgentNode) => boolean): void {
    const tree = this.deps.ctx.store.load();
    if (!tree) throw new Error('tree not initialised');
    for (const n of Object.values(tree.nodes)) {
      if (!pick(n) || this.scheduled.has(n.name)) continue;
      // durable traders and researchers get a timer whatever their status: an epoch may rebirth them mid-run; a paused
      // desk's agents get theirs too, and are skipped by tick() until the owner resumes the desk
      const reborn = (n.role === 'trader' || n.role === 'researcher') && (n.status === 'stopped' || n.status === 'pruned');
      if ((n.status !== 'active' && n.status !== 'paused' && !reborn) || !['utility', 'lead', 'trader', 'elder', 'desk', 'intel', 'researcher', 'embassy', 'scout', 'purse'].includes(n.role)) continue;
      if (n.durable === false) continue; // task nodes are ticked by their durable host's schedule below
      const every = n.role === 'utility' ? seconds(tree.stacks?.[n.team ?? '']?.utility.every ?? '60s')
        : n.role === 'elder' || n.role === 'intel' || n.role === 'embassy' ? 60 : n.role === 'researcher' ? 300 : n.instrument || n.role === 'scout' || n.role === 'purse' ? 30 : 15;
      this.scheduled.add(n.name);
      this.timers.push(setInterval(() => void this.tick(n.name), every * 1000));
    }
  }

  /**
   * ENS jobs per drain and how many run at once. Default: 2, one at a time (the delegated platform wallet sends one
   * transaction at a time and its keeper and registry writes wait behind ENS ones). With the pipelined ENS writer the
   * platform raises both: the writer is a wallet of its own, so draining more never holds up other work.
   */
  ensDrain = { max: 2, concurrency: 1 };

  /**
   * Drain the ENS queue now (in the background of the caller: never more than one drain at a time). Called by every
   * task sweep, and by the platform when the engine starts or a desk starts, so new names do not wait for a sweep.
   */
  kickEns(): Promise<{ done: number; failed: number }> {
    if (!this.ensQueue || this.busy.has('ens-queue')) return Promise.resolve({ done: 0, failed: 0 });
    this.busy.add('ens-queue');
    const r = this.ensQueue.drain(this.deps.ctx.ens, this.deps.ctx.ensOwner, this.ensDrain.max, this.ensDrain.concurrency);
    return r.catch(() => ({ done: 0, failed: 0 })).finally(() => this.busy.delete('ens-queue'));
  }

  /** Task nodes come and go within an epoch, so one sweep ticks every active one. */
  startTaskSweep(everySec = 120): void {
    this.timers.push(setInterval(() => {
      const t = this.deps.ctx.store.load();
      for (const n of Object.values(t?.nodes ?? {})) if (n.status === 'active' && n.durable === false && n.role === 'researcher') void this.tick(n.name);
      // a few ENS jobs per sweep: Sepolia is slow and names are never worth stalling an agent for
      void this.kickEns();
    }, everySec * 1000));
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.scheduled.clear();
  }
}
