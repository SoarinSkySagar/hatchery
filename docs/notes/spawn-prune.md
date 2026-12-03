# Spawn and prune (Task 6): verified live

- `pnpm -C engine vitest run test/spawn.test.ts`: 11 tests with fake ports (call order, budget, duplicate label, key control, token logging).
- Live: `pnpm -C engine tsx scripts/spawn-one.ts ../templates/example.yaml --team alpha [--prune]`
  - spawned alpha.hatchery.eth, utility.alpha..., trader.alpha... in ~223 s (dominated by Sepolia confirmations); ENS records resolve, trader allowance = 100 HBAR, ERC-8004 id linked.
  - prune took ~140 s: names unregistered and records blank, allowance gone, trader balance 0, root log shows `spawn` then `prune`.
- State: `data/tree.json` and `data/keys.json` (0600, gitignored). Keys are written the moment each account is created, so a failed spawn never strands funds. A failed spawn leaves no tree entry; its orphan accounts hold only the trader's 2 HBAR.
- Trader accounts are controlled by [traderKey, leadKey]; the engine sweeps with the lead key (the root key is not in that list).
- Budget: spawn refuses when live trader limits plus the new limit exceed the tree budget.
- ENSIP-26 keys used: `description` and `agent-endpoint[web]` (unverified against the spec text).
- Not yet covered: pruning a trader mid-transaction, FleetGuard (no-op port until Task 9), epoch reallocation of limits.
