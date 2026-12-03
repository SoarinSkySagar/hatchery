import { parseUnits } from 'viem';
import type { BlockRegistry } from '../blocks/registry';
import { mulberry32, mutate } from '../policy/mutate';
import { DEFAULT_OPTS, reallocate, type ReallocateOpts } from '../policy/reallocate';
import type { Stack } from '../stack/schema';
import type { EngineCtx } from '../tree/ports';
import { pruneTeam } from '../tree/prune';
import { spawnTeam } from '../tree/spawn';
import type { AgentNode, Tree } from '../tree/types';
import { now } from './common';

/** A scorer turns a team's results into a fitness in [-1, 1]. Jobs register their own (pnl, health, ...). */
export type Scorer = (team: string, tree: Tree, ctx: EngineCtx) => Promise<number>;
export interface ElderFlag {
  team: string;
  severity: 'low' | 'high';
  reason: string;
}

export interface RootOpts {
  scorers: Record<string, Scorer>;
  registry?: BlockRegistry;
  rng?: () => number;
  /** Findings from the elder (Task 13). A high-severity flag pauses the team before scoring. */
  flags?: (tree: Tree) => Promise<ElderFlag[]>;
  policy?: Partial<ReallocateOpts>;
}

export interface EpochSummary {
  epoch: number;
  fitness: Record<string, number>;
  allocations: Record<string, number>;
  paused: string[];
  pruned: string[];
  reproduced: string | null;
}

/** Used when no job has registered a scorer: fitness is held, so an epoch only re-applies the current standings. */
export const heldFitness: Scorer = async (team, tree) => tree.nodes[`${team}.${tree.root}`]?.fitness ?? 0;

export class Root {
  private rng: () => number;
  constructor(private ctx: EngineCtx, private opts: RootOpts) {
    this.rng = opts.rng ?? mulberry32(Date.now());
  }

  private tree(): Tree {
    const t = this.ctx.store.load();
    if (!t) throw new Error('tree not initialised');
    return t;
  }

  private teamNodes(tree: Tree, team: string) {
    const nodes = Object.values(tree.nodes).filter((n) => n.team === team && n.status !== 'pruned');
    return { lead: nodes.find((n) => n.role === 'lead')!, trader: nodes.find((n) => n.role === 'trader')!, all: nodes };
  }

  private async setTraderLimit(tree: Tree, team: string, limit: number) {
    const { trader } = this.teamNodes(tree, team);
    const stack = tree.stacks![team]!;
    if (trader.sepoliaAddress) {
      await this.ctx.fleet.setCaps(trader.sepoliaAddress, {
        maxPerSwap: parseUnits(String(Math.min(stack.trader.maxTrade, limit)), 18),
        maxPerDay: parseUnits(String(limit), 18),
      });
    } else {
      await this.ctx.hedera.setHbarAllowance(this.ctx.rootAccountId, this.ctx.rootKey, trader.hederaAccountId, limit);
    }
  }

  /** Change one team's spending limit (the Edit limit button). Must fit in the budget next to the other live teams. */
  async setTeamLimit(team: string, limit: number): Promise<void> {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number of at least 1');
    const tree = this.tree();
    const { lead, trader } = this.teamNodes(tree, team);
    if (!lead || lead.status !== 'active') throw new Error(`no active team "${team}"`);
    const others = Object.values(tree.nodes).filter((n) => n.role === 'trader' && n.status !== 'pruned' && n.name !== trader.name).reduce((s, n) => s + n.limit, 0);
    if (others + limit > tree.budget) throw new Error(`limit ${limit} exceeds the remaining budget ${tree.budget - others}`);
    await this.setTraderLimit(tree, team, limit);
    const stack = tree.stacks![team]!;
    tree.stacks![team] = { ...stack, limit, trader: { ...stack.trader, maxTrade: Math.min(stack.trader.maxTrade, limit) } } as Stack;
    tree.nodes[trader.name]!.limit = limit;
    this.ctx.store.save(tree);
    await this.ctx.ens.setRecords(trader.name, { text: { limit: String(limit) } });
    await this.ctx.ens.setRecords(lead.name, { text: { limit: String(limit) } });
    await this.ctx.log({ agent: tree.root, kind: 'intervention', ts: now(), data: { action: 'set-limit', team, limit } });
  }

  /** Pause a team: no allowance, no swaps, no new briefs acted on. The elder's high flags call this. */
  async pauseTeam(team: string, reason: string): Promise<void> {
    const tree = this.tree();
    const { lead, trader, all } = this.teamNodes(tree, team);
    if (!lead || lead.status !== 'active') return;
    if (trader.sepoliaAddress) await this.ctx.fleet.deactivate(trader.sepoliaAddress);
    await this.ctx.hedera.setHbarAllowance(this.ctx.rootAccountId, this.ctx.rootKey, trader.hederaAccountId, 0);
    await this.ctx.hedera.postMessage(tree.nodes[tree.root]!.topics.commands!, this.ctx.rootKey, { type: 'pause', payload: { team }, epoch: tree.epoch, ts: now() });
    for (const n of all) tree.nodes[n.name]!.status = 'paused';
    tree.nodes[trader.name]!.limit = 0; // a paused team holds no budget; the epoch gives its share to the others
    this.ctx.store.save(tree);
    await this.ctx.ens.setRecords(lead.name, { text: { status: 'paused' } });
    await this.ctx.log({ agent: tree.root, kind: 'intervention', ts: now(), data: { action: 'pause', team, reason } });
  }

  private childLabel(tree: Tree, parentTeam: string, generation: number): string {
    const base = parentTeam.replace(/-g\d+(-\d+)?$/, '').slice(0, 24);
    for (let i = 0; ; i++) {
      const label = `${base}-g${generation}${i ? `-${i}` : ''}`;
      const taken = tree.nodes[`${label}.${tree.root}`];
      if (!taken || taken.status === 'pruned') return label;
    }
  }

  /** score -> elder flags -> reallocate -> apply limits -> prune -> reproduce -> log. */
  async runEpoch(): Promise<EpochSummary> {
    let tree = this.tree();
    const epoch = tree.epoch + 1;
    const policy = { ...DEFAULT_OPTS, ...this.opts.policy };
    const leads = () => Object.values(tree.nodes).filter((n) => n.role === 'lead' && n.status !== 'pruned');

    // Elder findings: a high-severity flag pauses the team before it is judged
    const paused: string[] = [];
    for (const f of (await this.opts.flags?.(tree)) ?? []) {
      if (f.severity === 'high' && tree.nodes[`${f.team}.${tree.root}`]?.status === 'active') {
        await this.pauseTeam(f.team, f.reason);
        paused.push(f.team);
      }
    }
    tree = this.tree();

    // Score
    const fitness: Record<string, number> = {};
    for (const lead of leads()) {
      const team = lead.team!;
      const scorer = this.opts.scorers[tree.stacks![team]!.score];
      let f = 0;
      try {
        f = scorer ? await scorer(team, tree, this.ctx) : 0;
      } catch (e) {
        await this.ctx.log({ agent: tree.root, kind: 'finding', ts: now(), data: { team, error: `scorer failed: ${String(e).slice(0, 120)}` } });
      }
      fitness[team] = Number.isFinite(f) ? Math.max(-1, Math.min(1, f)) : 0;
    }

    // Decide
    const re = reallocate(
      leads().map((l) => ({ team: l.team!, fitness: fitness[l.team!]!, strikes: l.strikes, paused: l.status === 'paused' })),
      tree.budget, policy,
    );
    const allocations = { ...re.allocations };

    // A child needs its own limit; it comes out of the parent's share so the budget still adds up
    let reproduce = re.reproduce;
    let childLimit = 0;
    if (reproduce) {
      childLimit = Math.min(policy.floor, Math.floor(allocations[reproduce]! / 2));
      if (childLimit < 1) reproduce = null;
      else allocations[reproduce]! -= childLimit;
    }

    // Apply to the live teams that stay
    for (const lead of leads()) {
      const team = lead.team!;
      if (re.prune.includes(team) || lead.status === 'paused') continue;
      const limit = allocations[team]!;
      const stack = tree.stacks![team]!;
      await this.setTraderLimit(tree, team, limit);
      tree.stacks![team] = { ...stack, limit, trader: { ...stack.trader, maxTrade: Math.min(stack.trader.maxTrade, limit) } } as Stack;
      for (const n of this.teamNodes(tree, team).all) {
        const node = tree.nodes[n.name]!;
        node.fitness = fitness[team]!;
        node.strikes = re.strikes[team] ?? 0;
        if (node.role === 'trader') node.limit = limit;
      }
    }
    tree.epoch = epoch;
    this.ctx.store.save(tree);
    for (const lead of leads()) {
      const team = lead.team!;
      if (re.prune.includes(team) || lead.status === 'paused') continue;
      const { trader } = this.teamNodes(tree, team);
      const text = { limit: String(allocations[team]), fitness: fitness[team]!.toFixed(3), status: 'active' };
      await this.ctx.ens.setRecords(lead.name, { text });
      await this.ctx.ens.setRecords(trader.name, { text });
    }

    // Prune (pruneTeam reads the saved tree)
    for (const team of re.prune) await pruneTeam(team, this.ctx);

    // Reproduce
    let reproduced: string | null = null;
    if (reproduce) {
      tree = this.tree();
      const parent = tree.nodes[`${reproduce}.${tree.root}`]!;
      const stack = tree.stacks![reproduce]!;
      const generation = parent.generation + 1;
      const label = this.childLabel(tree, reproduce, generation);
      const child: Stack = {
        ...stack, team: label, limit: childLimit,
        trader: { ...stack.trader, maxTrade: Math.min(stack.trader.maxTrade, childLimit) },
        genome: mutate(stack.genome, stack.genomeBounds, this.rng),
      };
      await spawnTeam(child, this.ctx, { lineage: { parentTeam: reproduce, generation } });
      reproduced = label;
    }

    const summary: EpochSummary = { epoch, fitness, allocations: reproduced ? { ...allocations, [reproduced]: childLimit } : allocations, paused, pruned: re.prune, reproduced };
    await this.ctx.log({ agent: tree.root, kind: 'realloc', ts: now(), data: summary });
    return summary;
  }
}

export type { AgentNode };
