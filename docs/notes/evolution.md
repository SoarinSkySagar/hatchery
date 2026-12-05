# Tree evolution: verified live (2026-12-06)

- Rules: `engine/src/tree/evolve.ts` (probation, genome, idle, compute flow, focus, researcher rebirth), `engine/src/agents/rebirth.ts` (trader rebirth on chain), applied in `engine/src/agents/epochV2.ts` (phase 0 bookkeeping, phase 3 cut score, phase 5 researcher cuts and surviving branches, phase 5b trader cuts).
- Tests: `test/evolve.test.ts`, `test/epochV2.test.ts`, `test/research.test.ts`, `test/runner-evolve.test.ts`.
- Live evo1 (first epoch): the 8 durable researchers pruned during perf1 were reborn as generation 1 with a focus (`hashgraph council`, `ETH ETF`), and got compute again.
- Live evo2 (0.83 h, 5-minute epochs, probation 10 min, idle 15 min): epoch 46 kept 8 task-node branches with rep 1.5-1.6 (`survived` journal entries); one surviving branch opened a bull/bear debate at depth 5. Epoch 47 cut `social.intel.hbar-desk` (low-rep 0.14) and `perps.hbar-price` (idle), both reborn; the trader kept $74.99 and got genome `{minConf 0.50, size 0.86, cool 1.00}`. No rebirth failures.
- Money split per epoch: 43-83 s (was about 207 s) once the registry caps had headroom.
- Gotchas: a Hedera trader's fee HBAR (topped up to 15 HBAR) is not a position and a rebirth does not sell it; a losing perp position (equity 0) still counts as activity; trader fields written while an epoch runs (lastActiveAt, lastActionAt, orders) are merged into the epoch's save instead of being overwritten.
- Run flags: `--probation-min` (default 60), `--idle-min` (default 120). Probation also needs 3 epochs.
