import type { BlockRegistry } from '../blocks/registry';
import type { Llm } from '../llm/client';
import type { EngineCtx } from '../tree/ports';
import { type AgentDeps } from './common';
import { Elder } from './elder';
import { leadTick } from './lead';
import { traderTick } from './trader';
import { utilityTick } from './utility';

const seconds = (every: string) => Number(every.slice(0, -1)) * { s: 1, m: 60, h: 3600 }[every.slice(-1) as 's' | 'm' | 'h'];

export class Runner {
  readonly deps: AgentDeps;
  private timers: ReturnType<typeof setInterval>[] = [];
  private busy = new Set<string>();
  private elder: Elder;

  constructor(ctx: EngineCtx, llm: Llm, registry: BlockRegistry) {
    this.deps = { ctx, llm, registry, cursors: new Map(), halted: new Map() };
    this.elder = new Elder(ctx);
  }

  /** Run one agent's loop body once. Errors are logged, never thrown into the timer. */
  async tick(name: string): Promise<void> {
    const tree = this.deps.ctx.store.load();
    const node = tree?.nodes[name];
    if (!node || this.busy.has(name)) return;
    this.busy.add(name);
    try {
      if (node.role === 'utility') await utilityTick(this.deps, name);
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
  start(): void {
    const tree = this.deps.ctx.store.load();
    if (!tree) throw new Error('tree not initialised');
    for (const n of Object.values(tree.nodes)) {
      if (n.status !== 'active' || !['utility', 'lead', 'trader', 'elder'].includes(n.role)) continue;
      const every = n.role === 'utility' ? seconds(tree.stacks?.[n.team ?? '']?.utility.every ?? '60s') : n.role === 'elder' ? 60 : 15;
      this.timers.push(setInterval(() => void this.tick(n.name), every * 1000));
    }
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }
}
