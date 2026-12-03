# Epoch loop (Task 12): verified live

- Policy (pure, `engine/src/policy/`): `pnlFitness`, `healthFitness`, `reallocate` (floor + proportional split, strikes, prune after 2, breed best positive team under maxTeams), `mutate` (seeded, bounded). 13 tests incl. a 1000-case property test: integers, no NaN, sums exactly to the budget.
- Root (`engine/src/agents/root.ts`): `runEpoch()` = elder flags (high severity pauses a team) -> score -> reallocate -> child's limit carved from the parent's share -> apply (Hedera allowance or FleetGuard caps) -> ENS `limit`/`fitness`/`status` -> prune -> breed via spawnTeam with lineage -> `realloc` log. 13 tests with fake chains.
- Scorers are plugins (`scorers: { pnl: fn }`): a job supplies how its teams are scored. The live demo used fixed scores (win 0.8, demo 0.1, lose -0.6).
- Live (`scripts/demo-epoch.ts`): epoch 1 split 300 HBAR (win 134, demo 66, lose 50) and bred win-g1 (50). Epoch 2: lose got its second strike and was pruned (ENS role empty, FleetGuard registry inactive), win bred win-g1-1 (mutated genome, `hatchery.parent-team=win`), allocations total exactly 300.
- Bug found by tests: a paused team's limit still counted against the budget; pausing now zeroes it.
- Infra gotcha: the Sepolia wallet 0x77Be... carries an EIP-7702 delegation (MetaMask delegator), so public RPCs allow one in-flight tx. `withTxRetry` (src/evm/retry.ts) retries and resets the nonce manager. Never run two engine processes with the same key at once.
- Not covered: spawnTeam is not resumable after a mid-spawn failure (orphan accounts/names must be cleaned by hand); pause/resume API; real job scorers.
