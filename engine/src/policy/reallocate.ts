export interface TeamScore {
  team: string;
  fitness: number;
  strikes: number;
  paused: boolean;
}

export interface ReallocateOpts {
  /** Minimum share for every surviving team. */
  floor: number;
  /** Fitness below this earns a strike. */
  pruneBelow: number;
  maxTeams: number;
  /** Consecutive strikes that remove a team. */
  maxStrikes: number;
}

export interface Reallocation {
  /** Integer limits per team; pruned and paused teams get 0. Sums to the budget whenever a team is active. */
  allocations: Record<string, number>;
  prune: string[];
  /** Best positive-fitness team to breed from, or null. */
  reproduce: string | null;
  /** New strike counts for the teams that survive (paused teams keep theirs). */
  strikes: Record<string, number>;
}

export const DEFAULT_OPTS: ReallocateOpts = { floor: 50, pruneBelow: -0.3, maxTeams: 4, maxStrikes: 2 };

const safe = (x: number) => (Number.isFinite(x) ? x : 0);

/**
 * Allocation rule: drop pruned and paused teams (they get 0) -> every remaining team gets `floor` ->
 * the rest is split in proportion to max(fitness, 0), or equally if every fitness is <= 0 -> floor each share to an
 * integer -> the remainder goes to the highest-fitness team. Always integers, never NaN, never above budget.
 */
export function reallocate(teams: TeamScore[], budgetIn: number, o: Partial<ReallocateOpts> = {}): Reallocation {
  const opts = { ...DEFAULT_OPTS, ...o };
  const budget = Math.max(0, Math.floor(safe(budgetIn)));
  const allocations: Record<string, number> = {};
  const strikes: Record<string, number> = {};
  const prune: string[] = [];
  const live: { team: string; fitness: number }[] = [];

  for (const t of [...teams].sort((a, b) => a.team.localeCompare(b.team))) {
    const fitness = safe(t.fitness);
    allocations[t.team] = 0;
    if (t.paused) {
      strikes[t.team] = t.strikes; // paused teams are not judged and keep their strikes
      continue;
    }
    const s = fitness < opts.pruneBelow ? t.strikes + 1 : 0;
    if (s >= opts.maxStrikes) {
      prune.push(t.team);
      continue;
    }
    strikes[t.team] = s;
    live.push({ team: t.team, fitness });
  }

  if (live.length === 0) return { allocations, prune, reproduce: null, strikes };

  // Best team: highest fitness, ties broken by name (live is already name-sorted, so first wins)
  const best = live.reduce((a, b) => (b.fitness > a.fitness ? b : a));
  const positive = live.filter((t) => t.fitness > 0);
  const posSum = positive.reduce((s, t) => s + t.fitness, 0);

  if (posSum <= 0) {
    const each = Math.floor(budget / live.length);
    for (const t of live) allocations[t.team] = each;
  } else {
    const floorEach = Math.min(opts.floor, Math.floor(budget / live.length));
    const rest = budget - floorEach * live.length;
    for (const t of live) {
      const share = t.fitness > 0 ? Math.floor((rest * t.fitness) / posSum) : 0;
      allocations[t.team] = floorEach + share;
    }
  }
  const given = live.reduce((s, t) => s + allocations[t.team]!, 0);
  allocations[best.team]! += budget - given;

  const reproduce = best.fitness > 0 && live.length < opts.maxTeams ? best.team : null;
  return { allocations, prune, reproduce, strikes };
}
