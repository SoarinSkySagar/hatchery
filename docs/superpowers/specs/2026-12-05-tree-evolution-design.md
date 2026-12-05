# Tree evolution: cut the weak decision makers, keep the good branches, replace every cut with an experiment

Date: 2026-12-05. Branch: v2. Status: approved approach, awaiting design approval.

## Why

Each account has one root agent with everything below it, and the account's tree should be a self-improving
engine: prune what does badly, keep what does well, keep experimenting, and repeat. The live runs (t-runs, ab1/ab2,
perf1) showed the v2 tree does only the first half, and does it unevenly:

- **Traders are never cut for poor decisions.** The only trader exit is the CPPI stop-loss (a 40 % drawdown with the
  live `s = 0.4`). Trader reputation is `rep * exp(2 * return)`, so reaching the 0.2 floor needs about a 55 % loss,
  and no rule acts on the floor for traders anyway. Two perps traders made 0 trades in 4 hours and sit at rep ~0.93.
- **Researchers are cut on noise.** Brier scores on 10-minute moves are close to coin flips; 8 of 10 desk researchers
  were pruned within 3 hours of perf1, and 3 desks went silent for the rest of the run.
- **The tree cannot go deep.** Every desk has `intel.maxDepth: 4` (root 0, desk 1, intel 2, researcher 3, task
  nodes 4), so task nodes can never split. And `retireTaskNodes` retires *every* task node at every epoch, good or
  bad: 315 were created and thrown away. The tree regrows the same shallow shape instead of accumulating.
- **Nothing replaces a cut agent.** No breed, mutate or respawn exists in v2.

## Goals

1. Decision makers (traders and researchers alike) are cut for sustained poor results, after a fair trial.
2. Every cut is immediately replaced by an experiment: a variant with different settings (traders) or a different
   research focus (researchers).
3. Research branches that forecast well survive across epochs and can keep splitting deeper. There is no fixed
   depth limit; growth is bounded only by compute, which is earned by reputation.
4. All of it is visible: every cut, rebirth, survival and genome is a journal entry (and so in the sealed epoch).

## Non-goals

- The smart-money researcher and whale tracking (approved, next project; it will plug into this tree).
- Changing the CPPI stop-loss, the money split, or the intel merge.
- New desks or new Hedera accounts for replacements (see "slot rebirth").

## Anti-goals (would make this a failure even if it works)

- Cutting on noise: a new variant cut before it had a fair number of epochs.
- Runaway cost: unbounded LLM calls or HBAR spend from deep trees.
- A cut that leaves a desk with no researchers or no traders (today's failure).

## Approaches considered

1. **Slot rebirth (picked).** A cut durable agent keeps its account, keys, topics and ENS name; it is reborn in place
   as generation n+1 with a new genome and a fresh reputation and baseline. Cheap (no new accounts or topic key
   changes), the desk never loses a slot, and lineage is visible through `generation`.
2. **Spawn new agents for every replacement.** New Hedera account, new KeyList on the intel reports topic, new ENS
   subname. Truer to "new agent", but costs HBAR and several slow Sepolia/ENS writes per replacement, and the
   number of agents grows without bound.
3. **Rank tournament.** Each epoch, the worst agent per desk is replaced whatever its absolute score. Always
   experimenting, but it cuts a desk's worst even when everyone is doing fine, which is the noise problem again.

Slot rebirth was chosen: it gives replacement-on-every-cut without the account and ENS cost, and the probation rule
below handles noise.

## Design

### 1. Probation (fair trial)

Every durable researcher and trader has `bornAt` (unix seconds) and `bornEpoch`. It cannot be cut until it has lived
`PROBATION` of wall-clock time *and* at least 3 epochs (default 1 hour; a run flag can change it). Times are wall-clock,
not epoch counts, so the rules mean the same with 3-minute test epochs and 30-minute production epochs *(builder
call)*. Existing agents get `bornAt` = now when the change first runs.

### 2. Cutting traders

- The money split is unchanged: it keeps using `rep` with `eta = 2`. Cutting uses a separate **`score`** on each
  trader: `score = score * exp(30 * return)`, clamped like rep, reset to 1 at birth. A consistent loss of about 5 % of
  capital over the trial gets `score` to the floor, while a flat trader stays near 1 *(builder call: keeps the
  allocation non-goal intact)*.
- A trader past probation with `score < 0.2` for 2 epochs in a row is cut (same rule as researchers).
- A trader past probation with **no activity for 2 hours** (default; run flag) is cut as idle. Activity is any
  executed trade, an open perp position, holdings of the asset, or a queued buyer order; a trader holding a position
  is not idle *(builder call)*. The node keeps `lastActiveAt`, updated by the trader code, so it survives restarts.
- The CPPI stop-loss stays as it is, and so does its 20 % cut of the tree risk factor. A stopped trader is reborn
  after its stop, so stops no longer leave a slot empty, but it is reborn with `rep = 0.5` (allocation weight) so the
  slot earns its money back instead of being refilled to an average share *(builder call)*. No cap on generations.

### 3. Trader genome

`genome` (already on every node, unused in v2) gets three per-trader parameters the trading code reads:

| key | meaning | start | bounds |
|---|---|---|---|
| `minConf` | confidence needed to act | desk `minConfidence` | 0.35-0.8 |
| `size` | multiplier on the CPPI exposure | 1 | 0.5-1.5 |
| `cool` | multiplier on the cooldown | 1 | 0.5-2 |

Rebirth mutates the genome with the existing `mutate()` (each value x (1 +- 20 %), clamped). The parent for the
mutation is the **best trader of the same instrument in the tree** when there is one with rep > 1, otherwise the cut
trader itself; so good settings spread and bad ones are not copied.

### 4. Trader rebirth (on chain)

On a cut: close any perp position, sell holdings to tUSD, keep the cash with the trader (no deactivate), then reset:
`generation + 1`, new genome, `rep = 1` (0.5 after a stop), `score = 1`, `lowRepEpochs = 0`, `bornEpoch`, `bornAt`,
`lastActiveAt = now`, `risk.V0 = lastValue = current capital`, `status = active`. A stopped trader is also
re-registered as active on the venue. The epoch's money split then treats it like any trader of that rep.

The ERC-8004 identity and its feedback history stay with the slot: the on-chain record is the slot's honest history.
The generation is written to ENS (`hatchery.generation`) on the next slow-write epoch *(builder call)*.

### 5. Researcher rebirth

A durable researcher (news/social) past probation that is cut is reborn in place the same way (generation + 1,
rep 1, bornEpoch). It gets a new **focus**: the topic of the best-scoring research branch in its desk in the last
epoch, or if there is none, the next query in the desk's list. The focus is added to its search query. Its old
task-node children are retired with it.

### 6. Branches that survive, and no depth limit

- At the epoch, a task node survives if it reported a forecast this epoch and its rep after scoring is >= 1 (it
  beat a coin flip). Others are retired as today. Survivors keep ticking next epoch and may split again.
- `intel.maxDepth` is removed as a hard limit (the field stays in the YAML schema as optional and is ignored, so old
  trees load). A node can split when it has compute: each child needs >= 1 compute, taken from the parent.
- Compute flows down the whole tree by reputation each epoch: desk -> durable researchers (as today), then each
  researcher splits its compute between itself and its surviving children in proportion to rep, recursively.
  Total LLM calls per epoch stay bounded by the compute pool (150), so depth costs nothing extra in total.
- Long names: each level adds a label to the name. Labels from splits are shortened to 16 characters, and the
  `Forecast.by` limit goes from 160 to 512 characters.

### 7. Visibility

Journal entries (so the API, the dashboard feed and the sealed Merkle tree all see them): `cut` (who, why: low-rep,
idle, stopped; rep; epochs alive), `reborn` (who, generation, new genome or focus, parent of the mutation),
`survived` (task node, rep, depth). The epoch summary and the run-live `EPOCH` line gain `cut`, `reborn` and
`deepest` (max active depth).

## Constraints

- Only one engine process writes `data/`. All changes run inside the epoch in that process.
- Hedera root writes stay in nonce order (one chain at a time, see the split-step change).
- No mainnet, no new accounts, no new ENS names for rebirths (records are updated on the usual slow-write epochs).
- Existing tests keep passing; every new rule gets a test that fails without it.

## Left to the builder

- Exact journal field names, and where the rebirth helpers live (`policy/` vs `tree/`).
- How the idle count is read (journal scan vs a counter on the node), as long as it survives restarts.
- The run-live flag names for `PROBATION` and the trader `eta`.
