# Hatchery docs

Start with the [project README](../README.md). Then:

## Guides

| Document | What |
|---|---|
| [WALKTHROUGH.md](WALKTHROUGH.md) | Every screen of the live site, from sign-in to proofs, with screenshots and what happens behind each step |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it is built: the platform process, sign-in, signup, desks, money flow, the epoch, risk, evolution, proofs, ENS writes, storage, contracts, security, code map |
| [API.md](API.md) | Every HTTP route with auth, responses, errors and rate limits |
| [DEPLOY.md](DEPLOY.md) | Local development, every environment variable, Docker, Render, Neon, Vercel, operations, live experiments |
| [../proof.md](../proof.md) | The perf1 run, proven: on-chain balances, money moved, 20 Merkle seals, all 79 trades |

Screenshots are in [screenshots/](screenshots) (the live site, 7 Dec 2026). The perf1 proof data is in
[proofs/perf1/](proofs/perf1): engine reports, per-epoch money flows, every epoch's journal and seal, the on-chain
snapshot and transaction checks.

## Design specs (in the order they were written)

| Spec | What it decided |
|---|---|
| [2026-12-03 Hatchery design](superpowers/specs/2026-12-03-hatchery-design.md) | v1: governed agent teams, the elder, spending limits on chain, the three sponsors |
| [2026-12-05 v2 design](superpowers/specs/2026-12-05-hatchery-v2-design.md) | The recursive money-earning tree: desks, intel, researchers, debaters, reputation, CPPI risk, perps, proofs, the embassy |
| [2026-12-05 tree evolution](superpowers/specs/2026-12-05-tree-evolution-design.md) | Cut weak decision makers, rebirth each as an experiment, keep the branches that call it right |
| [2026-12-06 smart money](superpowers/specs/2026-12-06-smart-money-design.md) | Follow winning Hyperliquid traders and whales, explain them with the news in one planning call |
| [2026-12-06 v3 per-user trees](superpowers/specs/2026-12-06-v3-per-user-trees-design.md) | One tree per user under `hatchery.eth`, MetaMask sign-in, signup, the platform process |

Build plans: [v1](superpowers/plans/2026-12-03-hatchery.md), [v2](superpowers/plans/2026-12-05-hatchery-v2.md),
[tree evolution](superpowers/plans/2026-12-06-tree-evolution.md), [smart money](superpowers/plans/2026-12-06-smart-money.md).
The v3 work after the spec (deposits, user-controlled desks, Postgres, ENS search and speed-ups, the 512 MB profile,
deployment) is described in [ARCHITECTURE.md](ARCHITECTURE.md) and [DEPLOY.md](DEPLOY.md).

## Verified notes

Short notes written while each part was checked against the real testnets, with the gotchas found:

| Note | Covers |
|---|---|
| [hedera.md](notes/hedera.md) | Key lists, allowances, submit-key topics, mirror-node quirks |
| [ensv2.md](notes/ensv2.md) | ENSv2 on Sepolia: registries, resolvers, records |
| [fleetguard.md](notes/fleetguard.md) | The Uniswap v4 hook, router and registry, deployed and tested |
| [spawn-prune.md](notes/spawn-prune.md) | Spawning and pruning agents |
| [runtime.md](notes/runtime.md) | The agent runtime and its guardrails, including a rejected prompt-injection report |
| [epoch.md](notes/epoch.md) | The epoch loop |
| [api-and-dashboard.md](notes/api-and-dashboard.md) | The read-only API and the dashboard wiring |
| [evolution.md](notes/evolution.md) | Tree evolution live (evo1, evo2) |
| [smart-money.md](notes/smart-money.md) | Smart money, whales and the planning call live (sm1) |
| [experiments/ab1-design.md](experiments/ab1-design.md) | The ab1 experiment design, written before the run |
