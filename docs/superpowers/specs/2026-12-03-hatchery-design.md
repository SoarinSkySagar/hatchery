# Hatchery — Design Spec

ETHGlobal Agentic Markets (async). Hacking: Thu 2026-12-03 10:30 pm IST → submissions due **Sun 2026-12-06 12:00 pm EST (10:30 pm IST)**.
Partner prizes claimed (max 3): **Hedera** (Smartest DeFi Agent; Most Profitable optional), **ENS** (AI Agents × ENSv2), **Uniswap** (Build with Uniswap).

## 1. What it is

Hatchery is a platform for **governed agent teams**. A human owns the top of an ENS subtree. Under it, a root agent spawns teams of agents, gives each team a spending limit, watches them through an "elder", and prunes or reproduces teams each epoch. Users can (a) pick a template job, (b) build their own stack from building blocks, or (c) drive it through an API.

## 2. Where each piece lives

| Piece | Chain / place | Role |
|---|---|---|
| Engine (agent code, loops, API) | Our Node/TS server | Runs agents; uses Hedera as its backbone |
| Money, limits, parent control, messaging, logs | **Hedera testnet** (296) | Accounts, HBAR allowances (HIP-336), KeyList parent control, HCS topics with submit keys |
| Agent names, tree, public config | **ENSv2 on Sepolia** | One subname per agent; records hold role, limit, lineage, stack config, Hedera address, ERC-8004 link |
| Agent identity | **ERC-8004 on Sepolia** | One registry entry per trading agent; linked from ENS via ENSIP-25 |
| Ethereum-side trading + enforcement | **Uniswap v4 on Sepolia** | FleetRegistry + FleetGuard hook + FleetRouter; pool of two mock tokens |
| Hedera-side trading | SaucerSwap (testnet) | Swaps for News Desk traders |
| Demo lending protocol | MiniLend (our contract, Hedera testnet EVM) | Loan position the Loan Guardian protects |

No funds move between Hedera and Sepolia. The same engine and the same ENS tree govern both.

## 3. The tree

```
you.eth                               human: top parent
└── hatchery.you.eth                  root agent: budget, epochs, interventions
    ├── elder.hatchery.you.eth        watches all teams, reports to root, holds no money
    └── <team>.hatchery.you.eth       team lead: parent of its two agents
        ├── news.<team>…              utility agent: reads APIs, holds no money
        └── trader.<team>…            trading agent: spends only via its allowance
```

Roles: `root | elder | lead | utility | trader`.

## 4. Governance rules (user-defined, must be enforced)

1. **Parents control children directly**: set limits, pause, command, edit records, sweep funds, prune.
2. **Children have no control over parents**: no keys to the parent's account, name, topics or registry.
3. **Siblings may watch each other but never influence each other**; they report to their parent, and the parent decides.
4. **Elder child**: one child of root whose only job is watching siblings and reporting to root. Holds no money, does not compete for budget. Siblings can still report directly to root (including about the elder).
5. **Cousins / cross-branch**: may talk on a public `commons` channel. Commons messages are information only and never trigger a trade.

Consequence for data flow: a utility agent does **not** send data straight to its sibling trader. It posts a report to its team's `reports` topic; the **team lead** validates the report against the schema and forwards it to the trader as a `brief` on the team's `commands` topic. A trader acts only on its parent's commands. This is also the prompt-injection defence: raw web text never reaches the agent with money.

### Enforcement

| Rule | Hedera | ENS | Uniswap |
|---|---|---|---|
| Parent controls child | Child account key = KeyList threshold 1 of [childKey, parentKey]; parent sets child's HBAR allowance | Parent owns child subnames and their records | Root key is FleetRegistry owner |
| Child can't control parent | Child holds no key on parent account/topics | Child doesn't own parent name | Child isn't registry owner |
| Who may post where | HCS submit keys (below) | — | — |
| Spending limit | Trader draws from parent via approved transfer, max = allowance | `limit` record (public mirror) | FleetGuard per-swap and per-day caps |
| Prune | Allowance → 0, sweep child balance to parent | Remove subname | Registry `active=false` → swaps revert |

### HCS topics

| Topic | Submit key | Readers |
|---|---|---|
| `<parent>/commands` | parent only | that parent's children |
| `<parent>/reports` | KeyList threshold 1 of that parent's children | parent |
| `<agent>/log` | that agent only | everyone |
| `commons` | none (open) | everyone |

## 5. Money

- Budget asset on Hedera: **testnet HBAR** held by root. Leads hold no funds; root grants each team's **trader** an HBAR allowance = team limit.
- Trader "draws" HBAR from root via approved transfer into its own account only when acting; cumulative draws can never exceed the allowance (enforced by Hedera).
- Fees: root pays transaction fees for every agent's messages (agents only sign), so elder, leads and utility agents hold 0 HBAR. Traders keep 2 HBAR for the fees on their own allowance draws.
- Sepolia: root deploys two mock ERC-20s (tUSD, tETH), seeds a v4 pool, and mints tUSD to Sepolia traders. FleetGuard enforces their caps.

## 6. Building blocks and stacks

Utility blocks: `price-feed`, `news-api`, `lend-health` (reads MiniLend position), `http` (any user URL; safe because utility agents hold no money).
Trader blocks (built-in only; users cannot add trading code): `collateral-topup` (MiniLend), `saucerswap-swap`, `uniswap-swap` (via FleetRouter).
Score blocks: `pnl` (fitness = PnL ÷ limit, clamped to [-1, 1]), `health` (fitness = clamp((minHealth − 1.1) ÷ 0.4, −1, 1)).

A **stack** is a YAML/JSON file validated by a schema: team label, utility block + params + interval, trader block + params + prompt + `maxTrade`, `limit`, `venue` (`hedera` | `sepolia`), `score`, `genome` (numeric strategy params). The full stack JSON is stored in the team's ENS record `hatchery.stack`; its SHA-256 is logged to HCS at spawn.

Templates shipped: **Loan Guardian** (lend-health → collateral-topup, score health), **News Desk** (news-api → saucerswap-swap, score pnl), **ETH Desk** (price-feed → uniswap-swap on Sepolia, score pnl).

## 7. Epoch loop (root)

Triggered by API (`POST /epoch`) or interval. Steps: score every team → apply elder flags (high severity ⇒ pause team: allowance 0, registry inactive) → reallocate budget → prune teams below threshold for 2 consecutive epochs → reproduce the best team (mutated genome) if under `maxTeams` → write fitness/limit/status to ENS → log everything to root's HCS log.

Elder checks each epoch: trader action with no matching brief; draws > 80 % of allowance; agent silent > 2 epochs; FleetGuard reverts by that agent. Each finding is posted to `hatchery/reports` with severity `low | high`.

## 8. ENS records per agent

- `role`, `parent`, `generation`, `status`, `limit`, `fitness`, `hatchery.stack` (team node only)
- Hedera address via ENSIP-11 coinType **2147483944** (= 0x80000000 | 296)
- ENSIP-25 key `agent-registration[<ERC-7930 registry address>][<agentId>]` = `"1"` (traders)
- ENSIP-26 agent text records: description and API endpoint
- Stretch: Enhanced Access Control delegating `status` to the agent itself

## 9. Interfaces

REST API: `GET /tree`, `POST /stacks` (spawn from stack), `POST /teams/:label/prune`, `POST /epoch`, `GET /agents/:name/log`, `GET /agents/:name.json` (ERC-8004 agent URI).
Dashboard: tree view, team cards, live event feed, "Run epoch", builder form → `POST /stacks`.
Stretch: MCP server exposing the same operations.

## 10. Demo (2–4 min)

1. Spawn Loan Guardian + News Desk + ETH Desk from the dashboard; tree appears in ENS.
2. Crash MiniLend price; guardian draws from allowance and tops up collateral; HCS shows report → brief → action.
3. Planted injection in a news item: team lead drops the malformed report; an oversized trade attempt is blocked by Hedera allowance and by FleetGuard.
4. Elder flags it; root pauses the team; ENS `status` flips.
5. Run epoch: a team is pruned (name gone, Sepolia swap reverts), the winner reproduces (child subname with `parent` record).

## 11. Constraints

- $0 real spend: testnets, faucets, free LLM tiers (OpenAI-compatible endpoint), free hosting.
- From-Scratch track: no project code before hacking starts; frequent commits; spec/plan files and AI usage notes committed.
- Demo video 2–4 min, ≥ 720p, human voice.
- ENS needs a live demo URL that stays up through judging (~Dec 10).
- Uniswap needs `FEEDBACK.md` + feedback form + README pointing at the hook's lines.
