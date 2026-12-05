# Hatchery

A money-earning tree of AI agents that divides its own labour. You give the engine capital; a root agent splits the job "grow this capital" into smaller and smaller jobs: desks that trade, research agents that read news and social media, debaters that argue a call, and an embassy that talks to other agents. Every layer has written rules, every spending limit is enforced by a chain, every agent is named in ENS, and every decision can be proven afterwards with a Merkle root.

Built for ETHGlobal Agentic Markets with **Hedera**, **ENS** and **Uniswap**. Testnets only (Hedera testnet, Ethereum Sepolia), no real funds.

## The idea in one picture

```
hatchery.eth                      ROOT: owns the capital, splits it by reputation, runs epochs
├── elder                         watches everyone, reports to the root
├── warden                        risk officer: stop-loss and take-profit, tree-wide risk factor
├── notary                        hashes each epoch into a Merkle tree and anchors the root
├── embassy                       the outside world: gate (inbound), scout, purse
└── <desk>                        a job the user switches on (hbar-desk, eth-desk)
    ├── intel                     research manager
    │   ├── news                  reads news        ┐ share findings on a peers topic
    │   │   └── <topic> ...       sub-researchers   │ (split as deep as the limits allow)
    │   │       ├── bull          debaters argue one question; the researcher judges
    │   │       └── bear
    │   └── social                reads social      ┘
    ├── spot                      buy and sell after the news
    ├── perps                     long and short positions (Hedera EVM)
    └── buyer                     acquire tokens at set prices: conditional orders and the order board
```

Rules that always hold: parents control children and children never control parents; siblings may share findings but report to their parent, who decides; cousins talk only on a public channel that never triggers a trade; **readers never hold money and holders never read raw text**.

## How money is governed

- **Capital goes down the tree by reputation.** Every agent has a reputation. Traders gain it from profit, researchers and debaters from forecasts that called the real price move (Brier score). Each epoch a parent splits money, and the model-call budget, among its children in proportion to reputation. See [`engine/src/policy/split.ts`](engine/src/policy/split.ts), [`reputation.ts`](engine/src/policy/reputation.ts) and [`engine/src/agents/epochV2.ts`](engine/src/agents/epochV2.ts).
- **Risk tiers per trader (CPPI).** Safe on the original capital; only part of a profit is risked, with more leverage; even safer in a loss; a required stop-loss; an optional take-profit. See [`engine/src/policy/cppi.ts`](engine/src/policy/cppi.ts). A stop-loss closes the trader (positions first) and cuts the whole tree's risk factor by 20 %; clean epochs restore 5 % ([`engine/src/agents/warden.ts`](engine/src/agents/warden.ts)).
- **Limits live on-chain.** Hedera allowances, the Uniswap v4 `FleetGuard` hook, and registry checks inside our Hedera contracts. A prompt can say anything; the chain refuses.
- **P&L is meaningful.** A keeper posts real ETH and HBAR prices to oracles on both chains and trades our pools back to the real price ([`engine/src/market/keeper.ts`](engine/src/market/keeper.ts)), so a desk only makes money if its reading of the news beats the real market.

## Where each sponsor's technology is used

| | What | Where |
|---|---|---|
| **Hedera** | Parent-controlled accounts (key list of child and parent), HBAR and tUSD allowances, HCS topics with submit keys (who may post where), an HCS log of every decision and Merkle root, HatchAMM spot pool, **HatchPerp** long/short perps, HatchBoard order board, paid signals checked on the mirror node (x402-style) | [`engine/src/hedera/`](engine/src/hedera), [`contracts/src/HatchAMM.sol`](contracts/src/HatchAMM.sol), [`HatchPerp.sol`](contracts/src/HatchPerp.sol), [`HatchBoard.sol`](contracts/src/HatchBoard.sol), [`engine/src/embassy/`](engine/src/embassy) |
| **ENS** | ENSv2 on Sepolia: one subname per agent (`perps.hbar-desk.hatchery.eth`) with role, parent, limit, reputation, Hedera address (ENSIP-11), ERC-8004 link (ENSIP-25), agent endpoints; `hatchery.merkle` holds the latest epoch root; the embassy publishes an A2A agent card | [`engine/src/ens/`](engine/src/ens), [`engine/src/tree/spawnV2.ts`](engine/src/tree/spawnV2.ts), [`engine/src/embassy/embassy.ts`](engine/src/embassy/embassy.ts) |
| **Uniswap** | A v4 hook, `FleetGuard`, that lets only registered, active agents swap, through our router, within per-swap and per-day caps; a keeper-driven full-range pool on the real ETH price. See [`FEEDBACK.md`](FEEDBACK.md) | [`contracts/src/FleetGuard.sol`](contracts/src/FleetGuard.sol) (rule at lines 54 to 76), [`FleetRouter.sol`](contracts/src/FleetRouter.sol), [`contracts/test/FleetGuard.t.sol`](contracts/test/FleetGuard.t.sol), [`config/sepolia.json`](config/sepolia.json) |

Agent identity also uses ERC-8004 on Sepolia (every trader is registered and linked to its ENS name).

## Proofs

Every entry that reaches an HCS log also goes into an append-only journal. When an epoch ends the notary hashes the journal into a Merkle tree (keccak256, sorted pairs), posts the root to the root's Hedera log and sets the ENS record `hatchery.merkle`. `GET /api/proofs/:leafId` returns a path; the dashboard's **Proofs** page re-hashes the decision and checks the path **in your browser** ([`web/src/lib/merkle.ts`](web/src/lib/merkle.ts), tested for byte-for-byte parity with the engine). Script: `pnpm -C engine tsx scripts/verify-proof.ts e3-12`.

## Talking to other agents

The embassy has no keys and answers a fixed list of structured requests, so nothing an outside agent sends can reach an agent that moves money:

- `GET /.well-known/agent-card.json`, `POST /a2a` (A2A `message/send`): skills `quote`, `list-orders` (free) and `get-signal` (paid).
- `GET /signals/:desk` answers `402` with payment requirements (an exact HBAR transfer to the root carrying a one-time nonce as memo). The payment is verified on the Hedera mirror node, then the desk's latest forecast comes back with the Merkle leaf id that proves it was published. This follows the x402 flow but verifies payment directly instead of through a facilitator.
- Anyone can post or fill orders on `HatchBoard`; our agents are additionally capped by the registry.

## Run it

```bash
pnpm install
cp .env.example .env            # your own testnet keys (never committed)
pnpm -C engine exec vitest run  # unit tests, no network
cd contracts && forge test      # contract tests (see the note on contracts/lib below)
pnpm -C engine tsx scripts/serve.ts            # API on :8787 (ACTIONS=off for read-only)
npm --prefix web install && npm --prefix web run dev   # dashboard on :5173
```

Live scripts: `scripts/spawn-desks.ts hbar-desk eth-desk`, `scripts/keeper.ts`, `scripts/demo-v2.ts <desk>`.

`contracts/lib` (Uniswap v4 template dependencies) is not committed. Recreate it from <https://github.com/uniswapfoundation/v4-template>: clone with `--recurse-submodules`, run `git submodule update --init --recursive` inside `lib/uniswap-hooks/lib/v4-periphery` and `lib/uniswap-hooks/lib/v4-core`, then copy `lib/` into `contracts/lib`.

## Layout

```
engine/      TypeScript engine, tests (vitest), live scripts
contracts/   Foundry: FleetGuard hook, registry, router, MirrorOracle, HatchAMM, HatchPerp, HatchBoard
web/         Vite + React + Three.js site and live dashboard (tree, risk, proofs, activity)
templates/   Desk templates (hbar-desk, eth-desk)
config/      Deployed addresses (Hedera testnet, Sepolia)
docs/        Design specs (v1, v2), build plans, verified notes
```

## Timeline, stated plainly

The first design spec, build plan and the website were drafted on Dec 3 before the hackathon opened (about 5 to 6 pm IST). The engine, contracts, agents and everything in the v2 design (recursive tree, reputation, risk rules, perps, research, proofs, embassy) were written after it opened. The git history shows real commit times and was not rewritten.

## Honest limits

- Testnets only; token prices come from a keeper, not a market. Pool depth is small (the Hedera pool holds about $14 of HBAR), so trades must be small.
- Take-profit raises the trader's baseline (locks the gain in the floor) rather than sweeping funds; a stopped trader's remaining funds stay frozen in its account.
- Short-lived research and debate agents live inside their durable host's chain identity (ENS names for them are not registered one by one).
- Payments for signals are verified on the mirror node, not through an x402 facilitator.
- Free LLM tiers (Gemini, Groq fallback) rate-limit; any model error or invalid output becomes "do nothing".
