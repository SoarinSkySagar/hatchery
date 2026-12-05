import { mutate } from '../policy/mutate';
import { splitByReputation } from '../policy/split';
import type { AgentNode, Tree } from './types';

/**
 * Tree evolution rules (docs/superpowers/specs/2026-12-05-tree-evolution-design.md): a fair trial before any cut,
 * the trader genome and how it is mutated, when a trader counts as idle, and how compute flows down research
 * branches that survived. Pure functions over the tree; the epoch applies them.
 */
export interface EvolveOpts {
  /** Wall-clock trial before a node may be cut (seconds). */
  probationSec: number;
  /** ...and the epochs it must have lived through. */
  probationEpochs: number;
  /** A trader past probation with no activity for this long is cut as idle (seconds). */
  idleSec: number;
}
export const EVOLVE_DEFAULTS: EvolveOpts = { probationSec: 3600, probationEpochs: 3, idleSec: 7200 };

export const GENOME_BOUNDS: Record<'minConf' | 'size' | 'cool', [number, number]> = {
  minConf: [0.35, 0.8],
  size: [0.5, 1.5],
  cool: [0.5, 2],
};

const isV2Trader = (n: AgentNode) => n.role === 'trader' && !!n.instrument;
const isDurableResearcher = (n: AgentNode) => n.role === 'researcher' && n.durable !== false;

/** Nodes from before evolution existed start their trial now. */
export function ensureBirth(tree: Tree, epoch: number, nowSec: number): void {
  for (const n of Object.values(tree.nodes)) {
    if (!isV2Trader(n) && !isDurableResearcher(n)) continue;
    n.bornAt ??= nowSec;
    n.bornEpoch ??= epoch;
    if (isV2Trader(n)) {
      n.lastActiveAt ??= nowSec;
      n.score ??= 1;
    }
  }
}

export function pastProbation(n: AgentNode, epoch: number, nowSec: number, o: EvolveOpts): boolean {
  return nowSec - (n.bornAt ?? nowSec) >= o.probationSec && epoch - (n.bornEpoch ?? epoch) >= o.probationEpochs;
}

/** The trader's genome with any missing key at its start value. */
export function traderGenome(n: AgentNode, deskMinConf: number): Record<string, number> {
  return { minConf: deskMinConf, size: 1, cool: 1, ...pick(n.genome ?? {}, Object.keys(GENOME_BOUNDS)) };
}
const pick = (g: Record<string, number>, keys: string[]) => Object.fromEntries(keys.filter((k) => typeof g[k] === 'number').map((k) => [k, g[k]!]));

/** A new genome for a cut trader: mutated from the best same-instrument trader with rep > 1, else from its own. */
export function mutateTrader(tree: Tree, n: AgentNode, deskMinConf: number, rng: () => number): { genome: Record<string, number>; parent: string } {
  const best = Object.values(tree.nodes)
    .filter((t) => isV2Trader(t) && t.status === 'active' && t.instrument === n.instrument && t.name !== n.name && (t.rep ?? 1) > 1)
    .sort((a, b) => (b.rep ?? 1) - (a.rep ?? 1) || a.name.localeCompare(b.name))[0];
  const parent = best ?? n;
  return { genome: mutate(traderGenome(parent, deskMinConf), GENOME_BOUNDS, rng), parent: parent.name };
}

/** Deterministic seed per node and epoch (FNV-1a), so a rebirth can be replayed. */
export function seedFor(name: string, epoch: number): number {
  let h = 0x811c9dc5;
  for (const c of `${name}:${epoch}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

/**
 * Holding a position, the asset or a queued order is activity. `feeUsd` is the HBAR a Hedera trader keeps for fees
 * (topped up every epoch): only the asset above it counts, plus $1 of slack. `hasPosition` is an open perp position,
 * which counts even when it is losing (its equity then reads 0).
 */
export function isIdle(n: AgentNode, parts: Record<string, number>, nowSec: number, idleSec: number, feeUsd = 0, hasPosition = false): boolean {
  if (hasPosition) return false;
  if (Math.max(0, (parts.hbar ?? 0) - feeUsd) + (parts.eth ?? 0) > 1) return false;
  if ((parts.perpETH ?? 0) + (parts.perpHBAR ?? 0) > 0) return false;
  if (n.orders?.length) return false;
  return nowSec - (n.lastActiveAt ?? n.bornAt ?? nowSec) >= idleSec;
}

/** Give `amount` LLM calls to `name` and its live research branches below it, by reputation, all the way down. */
export function flowCompute(tree: Tree, name: string, amount: number, out: Record<string, number>): void {
  const node = tree.nodes[name];
  if (!node) return;
  const kids = Object.values(tree.nodes).filter((c) => c.parent === name && c.durable === false && c.role === 'researcher' && c.status === 'active');
  if (kids.length === 0) {
    node.compute = out[name] = amount;
    return;
  }
  const share = splitByReputation([node, ...kids].map((c) => ({ id: c.name, rep: c.rep ?? 1 })), amount, 1);
  node.compute = out[name] = share[name]!;
  for (const k of kids) flowCompute(tree, k.name, share[k.name]!, out);
}

export function deepestDepth(tree: Tree): number {
  return Object.values(tree.nodes).reduce((m, n) => (n.status === 'active' ? Math.max(m, n.depth ?? 0) : m), 0);
}

/** A reborn researcher's focus: the best branch topic its desk found this epoch, else the next query in the desk's list. */
export function nextFocus(tree: Tree, desk: string, scored: Set<string>, current: string | undefined, queries: string[]): string {
  const best = Object.values(tree.nodes)
    .filter((n) => n.durable === false && n.team === desk && scored.has(n.name) && (n.rep ?? 1) >= 1 && n.topic)
    .sort((a, b) => (b.rep ?? 1) - (a.rep ?? 1) || a.name.localeCompare(b.name))[0];
  if (best) return best.topic!;
  const i = current === undefined ? -1 : queries.indexOf(current);
  return queries[(i < 0 ? 1 : i + 1) % queries.length]!;
}

/** Rebirth in place: same account, keys and topics; a new generation with a fresh reputation and trial. */
export function rebirthResearcher(tree: Tree, n: AgentNode, focus: string, epoch: number, nowSec: number): string[] {
  Object.assign(n, { generation: (n.generation ?? 0) + 1, rep: 1, lowRepEpochs: 0, bornEpoch: epoch, bornAt: nowSec, focus, status: 'active' as const });
  const retired: string[] = [];
  for (const c of Object.values(tree.nodes)) {
    if (c.durable === false && c.status !== 'pruned' && c.name.endsWith(`.${n.name}`)) {
      c.status = 'pruned';
      retired.push(c.name);
    }
  }
  return retired;
}
