# Hatchery

Governed teams of AI agents. A human owns an ENS subtree; a root agent spawns agent teams as ENS subnames, funds them through Hedera allowances, enforces who may talk to whom with Hedera topic keys, and checks every trade with a Uniswap v4 hook. Built for ETHGlobal Agentic Markets (ENS, Hedera, Uniswap). Testnets only: Hedera testnet and Ethereum Sepolia, no real funds.

## How it fits together

| Piece | Where | What it does |
|---|---|---|
| Agent names and config | ENSv2 on Sepolia | One subname per agent (`trader.win.hatchery.eth`) with role, parent, limit, fitness, Hedera address and an ERC-8004 / ENSIP-25 link |
| Money, limits, messages | Hedera testnet | Child accounts controlled by their parent key, HBAR allowances (the spending cap), HCS topics with submit keys (who may post where), logs |
| Ethereum-side trading rules | Uniswap v4 on Sepolia | `FleetGuard` hook + `FleetRegistry` + `FleetRouter`: only registered, active agents, within per-swap and per-day caps |
| Engine | `engine/` | Spawn and prune teams, agent runtime, epochs (score, reallocate, cull, breed), elder watcher, read-only API with guarded actions |
| Website | `web/` | Landing site and a live dashboard (teams, agent tree, activity, interventions) |

Rules enforced: parents control children, children never control parents, siblings report to their parent instead of acting on each other, the elder reports to the root, and the agent that reads the web never holds money. Jobs (the data source and the trading action) are plugins; see `engine/src/blocks/registry.ts`.

## Layout

```
engine/      TypeScript engine, tests (vitest), live demo scripts
contracts/   Foundry project: FleetGuard hook, registry, router, tests, deploy script
web/         Vite + React + Three.js website and dashboard
templates/   Example team stack (YAML)
config/      Deployed Sepolia addresses
docs/        Design spec, build plan, verified notes for each part
```

## Run it

```bash
pnpm install
cp .env.example .env            # fill in your own testnet keys
pnpm -C engine vitest run       # unit tests (no network)
pnpm -C engine tsx scripts/serve.ts   # API on :8787 (ACTIONS=off for read-only)
npm --prefix web install && npm --prefix web run dev   # website on :5173
```

Contracts: `contracts/lib` (Uniswap v4 template dependencies) is not committed. Recreate it from <https://github.com/uniswapfoundation/v4-template> (clone with `--recurse-submodules`, then copy its `lib/` into `contracts/lib`), then `forge test` in `contracts/`.

## Timeline, stated plainly

The design spec, the build plan and the website were drafted on Dec 3 before the hackathon opened (about 5 to 6 pm IST). The engine, contracts, agents, elder, API and dashboard wiring were written after it opened (from about 11:40 pm IST on Dec 3). The git history shows real commit times; it was not rewritten.

## Status

Verified live on testnets: spawn and prune of whole teams (ENS, Hedera, ERC-8004), the agent loop with a real model, FleetGuard swaps and every cap, epochs that reallocate, cull and breed, and the elder pausing a team after an on-chain rejection. Real jobs (and their scorers) are still to be chosen; the built-in blocks are demos.
