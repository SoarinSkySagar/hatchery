# Tree Evolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decision makers (traders and researchers) are cut for sustained poor results after a fair trial and reborn
in place as mutated experiments; research branches that forecast well survive and can split without a depth limit.

**Architecture:** Pure rules live in a new `src/tree/evolve.ts` (probation, genome, idle, compute flow, survival
helpers); the on-chain trader rebirth lives in `src/agents/rebirth.ts`; `runEpochV2` calls them in its existing phases.
Traders read their genome in `situation()` / `ready()`. All engine-side, in the single writer process.

**Tech Stack:** TypeScript, vitest, viem, Hedera SDK (unchanged).

**Spec:** `docs/superpowers/specs/2026-12-05-tree-evolution-design.md`

## Global Constraints

- Only one engine process writes `data/`; all changes run inside the epoch in that process.
- Hedera root writes stay in nonce order (one chain at a time); a rebirth's chain writes happen before the money split.
- No mainnet, no new accounts, no new ENS names for rebirths.
- Probation: wall-clock `probationSec` (default 3600) AND at least `probationEpochs` (default 3) epochs.
- Trader cut score: `score = clampRep(score * exp(30 * return))`, reset to 1 at birth; cut when `score < 0.2` for 2 epochs in a row after probation.
- Idle cut: no activity for `idleSec` (default 7200) after probation; open perp, asset holdings > $1, or queued buyer orders count as activity.
- Allocation reputation keeps `eta = 2` (unchanged); a trader reborn after a stop gets `rep = 0.5`, other rebirths `rep = 1`.
- Genome keys and bounds: `minConf` 0.35–0.8 (start: desk `trading.minConfidence`, default 0.55), `size` 0.5–1.5 (start 1), `cool` 0.5–2 (start 1). Mutation: existing `mutate()`.
- Task node survives an epoch if it reported a forecast for that epoch AND its rep after scoring is >= 1.
- No depth limit: `intel.maxDepth` becomes optional and ignored. Split labels max 16 chars; `Forecast.by` max 512.
- No cap on generations. Existing tests keep passing (or are updated where the spec changes the behaviour, named below); every new rule has a test that fails without it.

## Review Focus

1. A survivor task node that did not report this epoch must not be re-scored on an old forecast (the intel reports topic is read from sequence 0). Test in Task 3.
2. A rebirth whose chain call throws must not abort the epoch or leave the node half-reset: log a `finding`, leave it as it was, retry next epoch. Test in Task 5.
3. A trader holding a position (perp open or asset held) is never cut as idle, however long since its last trade. Test in Task 2.
4. A desk whose durable researchers were all pruned before this change gets them back (migration). Test in Task 4.
5. A reborn (formerly stopped/pruned) node is ticked by the runner without restarting the process. Test in Task 6.

---

### Task 1: Node fields and genome-driven trading

**Files:**
- Modify: `engine/src/tree/types.ts` (AgentNode)
- Modify: `engine/src/traders/common.ts` (`situation`, `act`, `ready`)
- Test: `engine/test/traders.test.ts`

**Interfaces:**
- Produces on `AgentNode`: `bornAt?: number` (unix s), `bornEpoch?: number`, `score?: number`, `lastActiveAt?: number` (unix s), `focus?: string`.
- Produces: genome keys `minConf`, `size`, `cool` are read when present; absent keys mean today's behaviour.

- [ ] **Step 1: Write failing tests** in `traders.test.ts`:
  - `genome size scales the exposure`: node genome `{size: 0.5}` → `situation(...).E` equals half of the same node without genome.
  - `genome cool scales the cooldown`: `cooldownSec 600`, `lastActionAt = now - 400`, genome `{cool: 0.5}` → `cooling === false`; without genome → `true`.
  - `genome minConf overrides the desk threshold`: forecast confidence 0.5, desk minConfidence 0.55, genome `{minConf: 0.45}` → `ready()` true; without → false.
  - `a successful action sets lastActiveAt, a rejection does not`.
- [ ] **Step 2:** Run `pnpm -C engine vitest run test/traders.test.ts` — the four new tests FAIL.
- [ ] **Step 3:** Add the five fields to `AgentNode` (one doc line each). In `situation()`: `E = exposure(...) * (node.genome?.size ?? 1)`, cooldown `cooldownSec * (node.genome?.cool ?? 1)`. In `ready()`: threshold `s.node.genome?.minConf ?? spec.trading.minConfidence ?? MIN_CONFIDENCE`. In `act()` success branch also set `lastActiveAt` (not in the catch).
- [ ] **Step 4:** Run the file — all pass; run `pnpm -C engine vitest run` and `npx tsc --noEmit -p engine` — clean.
- [ ] **Step 5:** Commit `feat(traders): per-trader genome (minConf, size, cool) and lastActiveAt`.

### Task 2: Evolution rules (pure)

**Files:**
- Create: `engine/src/tree/evolve.ts`
- Test: `engine/test/evolve.test.ts`

**Interfaces:**
- Consumes: `mutate`, `mulberry32` (`src/policy/mutate.ts`), `splitByReputation` (`src/policy/split.ts`), `clampRep` / `traderRep` (`src/policy/reputation.ts`).
- Produces:
  - `export interface EvolveOpts { probationSec: number; probationEpochs: number; idleSec: number }` and `export const EVOLVE_DEFAULTS: EvolveOpts = { probationSec: 3600, probationEpochs: 3, idleSec: 7200 }`
  - `export const GENOME_BOUNDS: Record<'minConf'|'size'|'cool', [number, number]>`
  - `export function ensureBirth(tree: Tree, epoch: number, nowSec: number): void` — sets missing `bornAt`/`bornEpoch` on durable researchers and traders, missing `lastActiveAt` on traders (= nowSec), missing `score` on traders (= 1).
  - `export function pastProbation(n: AgentNode, epoch: number, nowSec: number, o: EvolveOpts): boolean`
  - `export function traderGenome(n: AgentNode, deskMinConf: number): Record<string, number>` — fills missing keys with start values.
  - `export function mutateTrader(tree: Tree, n: AgentNode, deskMinConf: number, rng: () => number): { genome: Record<string, number>; parent: string }` — parent = highest-rep active trader of the same `instrument` (any desk, not `n`) with rep > 1, else `n`.
  - `export function seedFor(name: string, epoch: number): number` — deterministic 32-bit hash of `${name}:${epoch}`.
  - `export function isIdle(n: AgentNode, parts: Record<string, number>, nowSec: number, idleSec: number): boolean` — false when `(parts.hbar ?? 0) + (parts.eth ?? 0) > 1`, or `(parts.perpETH ?? 0) + (parts.perpHBAR ?? 0) > 0`, or `n.orders?.length`; else `nowSec - (n.lastActiveAt ?? n.bornAt ?? nowSec) >= idleSec`.
  - `export function flowCompute(tree: Tree, name: string, amount: number, out: Record<string, number>): void` — gives `amount` to `name` and its active task-node researcher children (`parent === name`, `durable === false`) by `splitByReputation(..., 1)`, recursing into each child with its share; writes every node's compute to `node.compute` and `out`.
  - `export function deepestDepth(tree: Tree): number` — max `depth` over active nodes.

- [ ] **Step 1: Write failing tests** in `evolve.test.ts` (build a tree with `initRoot` + `spawnDesk` like `epochV2.test.ts`):
  - `probation needs both the time and the epochs` (3599 s / 5 epochs → false; 3600 s / 2 epochs → false; 3600 s / 3 epochs → true).
  - `ensureBirth fills only missing fields` (a node with `bornAt: 5` keeps 5).
  - `mutation stays inside the bounds and copies from the best same-instrument trader with rep > 1` (parent rep 1.5 → `parent` is its name; every key inside `GENOME_BOUNDS`; with no trader above 1 → parent is itself).
  - `same name and epoch give the same genome` (two runs with `mulberry32(seedFor(...))` equal).
  - `a trader holding a position or an asset is never idle` (perpHBAR 3 → false at 1 day idle; hbar 5 → false; orders → false; nothing held and 7200 s → true; 7199 s → false).
  - `compute flows down surviving branches by reputation and adds up` (researcher with two task children rep 2 and 1, three levels deep; total 30 → sum of all `out` values is 30, deeper child gets > 0).
  - `deepest depth counts only active nodes`.
- [ ] **Step 2:** Run `pnpm -C engine vitest run test/evolve.test.ts` — FAIL (module missing).
- [ ] **Step 3:** Implement `evolve.ts` with the signatures above. `seedFor`: FNV-1a over the string.
- [ ] **Step 4:** Run — PASS; tsc clean.
- [ ] **Step 5:** Commit `feat(tree): evolution rules: probation, genome, idle, compute flow`.

### Task 3: Branches that survive, no depth limit

**Files:**
- Modify: `engine/src/tree/taskNodes.ts` (`retireTaskNodes`)
- Modify: `engine/src/research/researcher.ts` (drop `canGrow`, label 16)
- Modify: `engine/src/messages/schema.ts` (`Forecast.by` max 512; LOG_KINDS + `'cut'`, `'reborn'`, `'survived'`)
- Modify: `engine/src/stack/desk.ts` (`maxDepth` optional)
- Modify: `engine/src/agents/epochV2.ts` (phases 4, 5, 7)
- Test: `engine/test/research.test.ts`, `engine/test/epochV2.test.ts`

**Interfaces:**
- Consumes: `flowCompute`, `deepestDepth` (Task 2).
- Produces: `retireTaskNodes(tree: Tree, hostName: string, keep?: Set<string>): string[]` — a kept node is retired anyway if any task-node ancestor is not kept. `EpochV2Summary.survived: string[]`, `EpochV2Summary.deepest: number`.

- [ ] **Step 1: Write failing tests.**
  - research: replace `the depth limit stops splitting and debating` with `there is no depth limit: a node at depth 9 with compute splits` (depth 9, compute 9, split of 2 → two children at depth 10). Keep `no compute left means no LLM call` as the bound. Add `split labels are at most 16 characters`.
  - schema: `a forecast by a 300-character name is valid`.
  - epochV2: `a task node that reported this epoch with rep >= 1 survives and keeps its compute share; one that did not report is retired` (post forecasts for epoch 0 from two task nodes, price up, one called up with 0.8, one down; third task node silent → only the first stays `active`, `s.survived` lists it, a `survived` journal entry exists).
  - epochV2: `children of a retired task node are retired with it`.
  - epochV2: `a forecast from an earlier epoch is not scored again` (set `tree.epoch = 1`, post a forecast with `epoch: 0` → its author's rep is unchanged after the epoch).
  - epochV2: `the summary reports the deepest active depth`.
- [ ] **Step 2:** Run both files — new tests FAIL.
- [ ] **Step 3: Implement.**
  - Phase 4: only forecasts with `f.epoch === tree.epoch` (the closing epoch) are scored; collect their `by` in `reportedNow: Set<string>`.
  - Phase 5: survivors = active task researchers with `reportedNow.has(name) && rep >= 1`; call `retireTaskNodes(tree, d.name, survivors)` (debaters are never kept); log `{kind: 'survived', agent: name, data: {rep, depth}}` per kept node.
  - Phase 7: after the durable researchers' share, `flowCompute(tree, r.name, share, compute)` instead of setting compute directly.
  - researcher: remove `canGrow` (debate/split gated only by compute and fanout); `label` slice 16; drop `maxDepth` from the local type.
  - desk schema: `maxDepth: z.number().int().min(1).optional()`.
- [ ] **Step 4:** Run `pnpm -C engine vitest run` — all pass (update `splits and debates queue ENS names` only if its expected depth string changes); tsc clean.
- [ ] **Step 5:** Commit `feat(research): branches that forecast well survive; no depth limit`.

### Task 4: Researcher rebirth with a new focus

**Files:**
- Modify: `engine/src/agents/epochV2.ts` (phase 0 migration, phase 5)
- Modify: `engine/src/research/researcher.ts` (query uses `focus`)
- Modify: `engine/src/tree/evolve.ts` (add `rebirthResearcher`, `nextFocus`)
- Test: `engine/test/epochV2.test.ts`, `engine/test/research.test.ts`, `engine/test/evolve.test.ts`

**Interfaces:**
- Consumes: `pastProbation`, `ensureBirth` (Task 2), `retireTaskNodes` (Task 3).
- Produces:
  - `export function nextFocus(tree: Tree, desk: string, scored: Set<string>, current: string | undefined, queries: string[]): string` — topic of the highest-rep task node of that desk in `scored` with rep >= 1; else `queries[(idx < 0 ? 1 : idx + 1) % queries.length]` where `idx = queries.indexOf(current)`.
  - `export function rebirthResearcher(tree: Tree, n: AgentNode, focus: string, epoch: number, nowSec: number): string[]` — `generation + 1`, `rep 1`, `lowRepEpochs 0`, `bornEpoch`, `bornAt`, `focus`, `status 'active'`; retires its task children; returns retired names.
  - `EpochV2Deps.evolve?: Partial<EvolveOpts>`; `EpochV2Summary.cut: { name: string; reason: 'low-rep' | 'low-score' | 'idle' | 'stopped' }[]`, `EpochV2Summary.reborn: string[]`. `summary.closed` keeps listing researchers that were cut.
- [ ] **Step 1: Write failing tests.**
  - epochV2: replace `closes a researcher after two epochs below the floor` with `a researcher below the floor for two epochs after probation is reborn with a new focus` (evolve `{probationSec: 0, probationEpochs: 0}`; status stays `active`, `generation` +1, `rep` 1, `focus` set, journal has `cut` (reason `low-rep`) and `reborn`).
  - epochV2: `a researcher inside probation is not cut` (defaults; after two low epochs still generation 0).
  - epochV2: `a desk whose researchers were pruned before gets them back` (status `pruned`, durable → after one epoch `active`, generation +1).
  - evolve: `nextFocus picks the best branch topic, else the next query`.
  - research: `a durable researcher with a focus searches with it, and without it when that finds nothing`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3: Implement.** Phase 0 (before phase 1): `ensureBirth`, then revive pruned durable researchers on active desks via `rebirthResearcher` (journal `reborn` with `reason: 'revived'`). Phase 5: on `lowRepEpochs >= 2`, if `pastProbation` → log `cut`, `rebirthResearcher`, log `reborn` (`{generation, focus}`), queue ENS removal of retired children; else leave it. Researcher query: `${topic} ${queries[0]} ${focus}` when focus set; on zero items retry without focus.
- [ ] **Step 4:** Run the suite — pass; tsc clean.
- [ ] **Step 5:** Commit `feat(tree): cut researchers are reborn in place with a new focus`.

### Task 5: Trader cut and on-chain rebirth

**Files:**
- Create: `engine/src/agents/rebirth.ts`
- Modify: `engine/src/agents/epochV2.ts` (phase 1 keeps parts; phase 3 score; new phase `5b traders evolve` before phase 6; ENS writes add `hatchery.generation`)
- Test: `engine/test/epochV2.test.ts`

**Interfaces:**
- Consumes: `mutateTrader`, `seedFor`, `isIdle`, `pastProbation` (Task 2), `traderRep`.
- Produces: `export async function rebirthTrader(ctx: EngineCtx, venues: Venues, name: string, o: { epoch: number; nowSec: number; stopped: boolean; deskMinConf: number }): Promise<{ generation: number; genome: Record<string, number>; parent: string; capital: number }>` — closes a perp position if any, sells asset holdings > $0.01, re-registers the agent when `stopped` (caps `capUsd ?? limit`, leverage `MAX_LEVERAGE` for perps else 1), reads capital, then resets: `generation + 1`, genome, `rep` (0.5 if stopped else 1), `score 1`, `lowRepEpochs 0`, `bornEpoch`, `bornAt`, `lastActiveAt = nowSec`, `risk.V0 = lastValue = capital`, `orders = []`, `status 'active'`.
- [ ] **Step 1: Write failing tests** (evolve `{probationSec: 0, probationEpochs: 0, idleSec: 7200}` unless stated):
  - `trader score falls 15x faster than allocation rep` (return −5 % → score ≈ exp(−1.5)·1, rep ≈ exp(−0.1)).
  - `a trader with score below 0.2 for two epochs is reborn: position closed, holdings sold, new genome, generation +1` (calls contain `close` then `spot:sell:…`; no `deactivate`; journal `cut` reason `low-score` and `reborn` with `parent` and genome).
  - `an idle trader past probation is reborn; one holding the asset is not`.
  - replace `a stopped trader leaves the pool` with `a stopped trader is reborn the same epoch with rep 0.5 and re-registered` (calls contain `register:<addr>` after `deactivate`; `s.money` includes it; status `active`).
  - `a trader inside probation is never cut for score or idleness` (defaults).
  - `a rebirth that fails on chain is logged and the trader is left unchanged` (venue.spot throws for that trader → finding `rebirth-failed`, generation unchanged, epoch completes).
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3: Implement.** Phase 1 stores `parts` per trader. Phase 3 also updates `score = traderRep(score ?? 1, r, 30)` and `lowRepEpochs` from `score < 0.2`. Phase 5b, per active desk, one trader at a time per chain (sequential is fine): cut list = traders with status `stopped` (this epoch or earlier), plus active past-probation traders with `lowRepEpochs >= 2` (reason `low-score`) or `isIdle` (reason `idle`). For each: log `cut`, `rebirthTrader` in try/catch, log `reborn`, set `values[name] = capital` so the split counts it. ENS phase writes `hatchery.generation`.
- [ ] **Step 4:** Run the suite — pass; tsc clean.
- [ ] **Step 5:** Commit `feat(tree): traders are cut for poor results or idleness and reborn as mutated variants`.

### Task 6: Runner and live script

**Files:**
- Modify: `engine/src/agents/runner.ts` (`start`, `tick`)
- Modify: `engine/scripts/run-live.ts` (flags, EPOCH line)
- Test: `engine/test/agents.test.ts` (or the runner test that exists)

**Interfaces:**
- Consumes: `EpochV2Deps.evolve`, `EpochV2Summary.cut/reborn/deepest` (Tasks 3–5).
- [ ] **Step 1: Write failing test** `a durable trader that was stopped at start is ticked once it is active again` (runner `start()` with a stopped trader; no tick while stopped; set active; next timer fire ticks it — use fake timers).
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3: Implement.** `start()` schedules durable traders and researchers whatever their status; `tick()` returns early for a v2 trader or researcher whose status is not `active`. run-live: `--probation-min` (default 60), `--idle-min` (default 120) passed as `evolve`; EPOCH line adds `cut`, `reborn`, `deepest`; usage line updated.
- [ ] **Step 4:** Full suite + tsc — clean.
- [ ] **Step 5:** Commit `feat(run-live): evolution flags; runner ticks reborn agents`.

### Task 7: Live check

- [ ] Run a short live run (`--hours 0.75 --epoch-min 5 --probation-min 10 --idle-min 20 --label evo1`) in the background; confirm in its log: EPOCH lines with `deepest` > 4 or survivors, at least one `cut`/`reborn` once probation passes, no `epoch-trader-step` or `rebirth-failed` findings, split step 1–2 minutes, no `REPORT` taken mid-epoch.
- [ ] Commit any fix with its test; then push `v2`.
