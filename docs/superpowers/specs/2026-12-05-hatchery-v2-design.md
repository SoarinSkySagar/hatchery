# Hatchery v2: a money-earning agent tree that divides its own labour

Extends `2026-12-03-hatchery-design.md` (v1). Everything v1 built and verified on testnets stays: ENSv2 names, Hedera accounts/allowances/topics, ERC-8004 identity, FleetGuard on Uniswap v4, spawn/prune, epochs, the elder, the API and dashboard. v1's rules (sections 4 and 5 there) still hold unless this document changes them.

Deadline: Sun 2026-12-06 10:30 pm IST. Written Sat 2026-12-05 ~01:00 IST, so about 45 hours of build time.

## 1. Intent

The user gives the engine a pot of capital. The root agent's one job is to **grow it**. That job is split down the tree into smaller and smaller jobs, as deep as useful, until each leaf has one narrow task (read one topic, argue one side, place one kind of trade). Every layer has written rules: what it may do, how much it may spend or use, when it is closed. Money only ever sits with the agents that trade; agents that read the outside world never hold money.

Why: to show (and win with) an agent economy that is useful because it is governed. Labour is divided with clear boundaries, capital follows proven skill, losses are capped by rules enforced on-chain, and every decision can be proven after the fact.

## 2. Goals, non-goals, anti-goals

Goals
- The agents can (1) buy and sell after reading news and social media, (2) open long and short positions, (3) acquire tokens from other agents or markets at set prices, plus whatever these need.
- Recursive division of labour with rules at every layer; allowances split down the tree in proportion to reputation.
- Risk rules per trading agent: safe on the original capital, riskier only on part of the profit, safer still in a loss, a required stop-loss and an optional take-profit. A stop-loss closes the agent and lowers the whole tree's risk.
- Other agents can find and contact us, pay for our signals and trade with us; we can find and contact them.
- Every decision is provable afterwards (Merkle roots anchored on Hedera and ENS).
- Profit and loss is meaningful on testnets (prices track the real market).

Non-goals
- Mainnet, real money, real bridges.
- Beating the market reliably. Judges score how smart and well-governed the agent is, not how much it earns (Hedera prize text).
- A general-purpose agent framework.

Anti-goals (would be a failure even if it works)
- Raw web or outside-agent text reaching an agent that holds money.
- A rule that exists only in a prompt. Every spending limit is enforced by a chain (Hedera allowance, FleetGuard, or the new contracts' caps).
- Cosmetic crypto: Merkle proofs, ENS records or ERC-8004 entries that nothing reads or that prove nothing.
- Hard-coded demo values pretending to be live.

## 3. Constraints

- $0 real spend: Hedera testnet, Sepolia, faucets, free LLM tiers (Gemini primary, Groq fallback), free hosting.
- Free LLM tiers rate-limit hard, so LLM calls are budgeted (section 6.4).
- Sepolia transactions take ~12 s each; one ENS name costs 1 to 3 transactions. Hedera transactions take ~3 to 5 s and are cheap.
- The Sepolia engine wallet carries an EIP-7702 delegation: one transaction in flight at a time (handled by `withTxRetry`; never run two engine processes with one key).
- Hedera EVM: `msg.value` is in tinybars (8 decimals).

## 4. Approaches considered

1. **Grow the v1 engine (chosen).** Generalise the fixed three-level team into a tree of any depth with new roles; keep all proven chain code. Lowest risk for 45 hours.
2. Rebuild on an agent framework (LangGraph, Hedera agent kits). More ready-made parts but a rewrite that discards tested code.
3. Keep fixed teams and simulate depth in config. Fast, but it is not the requested design.

## 5. The tree

```
hatchery.eth                       ROOT: owns the capital; splits it by reputation; runs epochs
├── elder                          permanent: watches everyone, reports to root (v1)
├── warden                         permanent: risk officer: tree risk factor, stop-loss/take-profit enforcement
├── notary                         permanent: builds each epoch's Merkle tree, anchors the root
├── embassy                        permanent: the outside world
│   ├── gate                       inbound: A2A + HCS-10 + x402 paid signals, order-board listings
│   ├── scout                      outbound: finds other agents, reads their offers (holds no money)
│   └── purse                      pays outside invoices within its allowance (reads no outside text)
└── <desk>                         SELECTABLE job, e.g. eth-desk (Sepolia), hbar-desk (Hedera)
    ├── intel                      research manager for this desk's asset
    │   ├── news                   source researcher  ┐ siblings share findings on a peers topic
    │   │   └── <topic>…           sub-researchers (split as deep as the budget allows)
    │   │       ├── bull           debater  ┐ argue one question; the parent judges
    │   │       └── bear           debater  ┘
    │   └── social                 source researcher  ┘
    │       └── <topic>…
    ├── spot                       trader: buy/sell
    ├── perps                      trader: long/short
    └── buyer                      trader: limit and OTC orders ("acquire X at price P")
```

- **Permanent children** (elder, warden, notary, embassy) are spawned with the root and cannot be pruned by epochs. **Desks** are the selectable jobs: the user picks which desks run (dashboard builder or API); each desk brings its own intel subtree and traders.
- **Kinds of node**: `manager` (splits work and allowance among its children, merges their reports), `researcher`, `debater`, `trader`, and the permanent roles. Root, desks and intel are managers.
- **Splitting rules**: a researcher may split its topic into sub-topics (at most `fanout` children, default 3) or open a debate (exactly two debaters), only while `depth < maxDepth` (default 5) and only if its compute allowance covers the children. The LLM proposes the split; the engine enforces the limits and rejects anything else.
- **Durable vs task nodes** (my call, because Sepolia is slow): desks, intel, source researchers, traders and permanent agents are **durable**: full identity (ENS name, Hedera account, own topics, ERC-8004 for traders and the embassy). Sub-topic researchers and debaters are **task nodes**: created and retired within epochs, they hold nothing, speak only through their host researcher's topics (the host signs), get an ENS name through a background queue when the queue has time, and are always present in the tree store, the HCS logs and the Merkle tree.

### 5.1 Relationship rules (v1 rules plus three changes)

1. Parents control children; children never control parents (unchanged).
2. Siblings may not command each other. **Change:** siblings of one family may share findings on their parent's `peers` topic (submit key: threshold 1 of the siblings). Peer messages are information only; each sibling still reports to the parent, and the parent decides. This is how news and social talk.
3. Cousins talk only on `commons`, information only (unchanged).
4. **Change:** a debater sees only its question and its opponent's last argument; the host researcher judges and turns the debate into a numeric report.
5. **Change:** anything from outside (embassy) is untrusted. Only structured requests in a fixed set reach `gate`; outside signals become reports only after strict schema validation and are weighed by the outside agent's own reputation.
6. Readers never hold money; holders never read raw text (v1 rule, now also for scout and purse).

## 6. Money, risk and reputation

### 6.1 Capital and allowances
- Capital: the root's HBAR (Hedera) and tUSD (Sepolia), set by the user.
- Every manager splits what it receives among its children in proportion to **reputation**, after a floor for each child: `share_i = floor + (rest) * rep_i / sum(rep)`. Integer amounts, never above what the manager has (the v1 `reallocate` guarantees, generalised).
- Money allowances go to traders (Hedera allowance; FleetGuard and contract caps on Sepolia/Hedera EVM). Non-trading agents receive a **compute allowance**: LLM calls per epoch. One currency of budgeting for the whole tree.

### 6.2 Trader risk rules (CPPI-shaped, as the user described)
For a trader with original capital `V0`, current value `V`, stop-loss fraction `s` (required), optional take-profit fraction `t`:
- floor `F = (1 - s) * V0`
- At or below the original (`V <= V0`): exposure `E = m_loss * (V - F)` when in loss, `m_base * (V - F)` at break-even. (`m_loss < m_base`: safer in a loss.)
- Above the original: `E = m_base * (V0 - F) + m_risk * k * (V - V0)` where `k` is the risky share of profit (default 0.5) and `m_risk > m_base` (risky only with part of the profit).
- Every multiplier is scaled by the **tree risk factor** `rho` (0..1) held by the warden.
- Stop-loss: if `V <= F`, the warden closes the trader (positions closed, allowance 0, registry inactive, ENS status `stopped`) and multiplies `rho` by 0.8. `rho` recovers 5 % per clean epoch, up to 1.
- Take-profit (optional): if `V >= (1 + t) * V0`, profit above `V0` is swept to the parent and `V0` resets.
- Defaults: `s = 0.2`, `t` unset, `m_base = 1`, `m_loss = 0.5`, `m_risk = 3`, `k = 0.5`, `rho = 1`. All per-desk configurable.
- `E` caps every new order's size together with the chain-enforced caps (`min(E, maxTrade, remaining allowance)`); perps also cap leverage (section 7.2).
- Research nodes have a threshold too: reputation below `repFloor` for 2 epochs closes the node; its parent may spawn a replacement.

### 6.3 Reputation
- Every node has `rep` (starts at 1).
- Traders: per epoch, `rep <- rep * exp(eta * r)` where `r` is the epoch's return on allocated capital (multiplicative weights; `eta = 2`).
- Researchers, debaters, outside signal providers: each report states a direction and confidence for the desk's asset over the next epoch. When the epoch closes, it is scored against the real price move (Brier score); `rep <- rep * exp(eta * (0.25 - brier))`. Managers' reputation is the allowance-weighted mean of their children's.
- Reputation is clamped to [0.05, 20], stored in the tree, written to ENS (`hatchery.rep`), included in the Merkle tree and, for traders and the embassy, posted as ERC-8004 feedback on Sepolia by a separate rater key (the registry refuses self-ratings by the owner).

### 6.4 Compute budget
- Root's compute pool per epoch (default 120 LLM calls) is split like money. A node that runs out stops for the epoch. Debates cost 2 to 4 calls, a split costs 1, a report 1.

## 7. Trading toolkit (the user's three requirements)

### 7.1 Spot: buy and sell after the news
- Sepolia: Uniswap v4 pool tUSD/tETH through FleetRouter and FleetGuard (built in v1).
- Hedera: **HatchAMM**, a small constant-product pool (HBAR <> tUSD on Hedera EVM) with the same agent registry and caps as FleetGuard. This gives the Hedera prize its on-Hedera DeFi action.

### 7.2 Long and short positions
- **HatchPerp** on Hedera EVM: isolated-margin perpetual on ETH/USD and HBAR/USD, collateral in tUSD, max leverage per agent from the registry (default 3x), price from the mirror oracle (7.4), liquidation at maintenance margin. Positions open, add, reduce and close. Funding rate omitted (my call: noise for a 48-hour demo).
- The `perps` trader's CPPI exposure caps notional; the contract's registry caps cap it again.

### 7.3 Acquire tokens at set prices (from other agents or markets)
- **HatchBoard** (an on-chain order board, Sepolia and Hedera EVM): anyone posts a limit order (sell A for B at price P, amount, expiry); anyone fills it atomically; partial fills allowed. Outside agents can fill ours and we can fill theirs; the embassy advertises our open orders.
- **Conditional orders**: the `buyer` trader keeps "buy X when price <= P" orders and executes them on the pool when the mirror price reaches P (or fills a matching board order first if it is better).

### 7.4 The mirror market (why P&L means something)
- A keeper (infrastructure, not part of the tree) reads real ETH/USD and HBAR/USD (CoinGecko, no key) and (a) posts them to a `MirrorOracle` on each chain, (b) trades the pools back toward the real price with its own test tokens.
- Desks therefore make or lose money only if their reading of news and social media anticipates the real market.

## 8. Research: news and social, split and argued

- Sources (no keys; verify in a spike): news from GDELT; social from Reddit JSON and Hacker News search. Each source researcher fetches, keeps raw text inside its own branch, and emits only numeric reports.
- A source researcher may split by topic ("ETF flows", "L2 activity", "regulation") and send a question to a debate ("Will ETH be higher next epoch given X?"). Bull and bear each argue; the host judges and emits `{direction, confidence, horizon, topic, sourceHashes}`.
- `news` and `social` post short structured findings to `intel/peers` and may cite each other; `intel` merges children's reports weighted by reputation into one brief per desk.
- Desk manager: turns the brief into instructions for its traders (spot size, perp side and leverage, conditional orders). Traders then apply their CPPI caps; the chain applies its caps.

## 9. Embassy: talking to other agents

- Discovery: ENS records on `embassy.hatchery.eth`: ENSIP-26 endpoints for A2A (agent card) and MCP, the HCS-10 inbound topic, ERC-8004 registration (the agent card served at its agentURI), payment preferences.
- Inbound (`gate`): A2A JSON-RPC `message/send` with a fixed skill list: `get-signal` (paid, x402), `list-orders`, `quote`. HCS-10 connection requests on the inbound topic get the same skills over a connection topic. Payments arrive in the root's Hedera account (x402 on Hedera; facilitator to verify in a spike, Blocky402 named in the prize text).
- Outbound (`scout` + `purse`): scout lists other agents (ERC-8004 registry, HCS-10 registry), asks for their signals or orders; purse pays fixed-price invoices from allowlisted sellers within its allowance; outside signals are validated and weighted by the provider's reputation (6.3).
- Every paid signal carries its Merkle leaf hash so the buyer can later verify it was published before the market moved.

## 10. Proofs: Merkle roots of every decision

- Identity-membership Merkle trees: dropped. ENS ownership plus ERC-8004 already prove who an agent is.
- Per epoch, the notary hashes every report, debate verdict, brief, decision, order, fill, reputation change and allocation (canonical JSON, with HCS sequence numbers) into a Merkle tree (keccak256, sorted pairs). The root goes to the root's HCS log and to ENS `hatchery.merkle` (latest epoch and root); history stays on HCS.
- API `GET /proofs/:leafId` returns leaf, path, root and the anchoring transactions; a verifier page and a script check it without trusting us.

## 11. Interfaces

- Job catalogue: desk templates (`eth-desk`, `hbar-desk`) as YAML; schema adds `risk` (section 6.2), `intel` (sources, maxDepth, fanout, debate on/off), `instruments` (spot, perps, board) and capital. Spawning a desk spawns its durable subtree.
- API additions: `POST /api/actions/desks` (spawn a desk from a template), `GET /api/proofs/:id`, `GET /a2a/agent-card`, `POST /a2a` (A2A), x402-protected `GET /signals/:desk`.
- Dashboard additions: tree page shows depth, roles, reputation and risk; a risk panel (rho, each trader's V0/F/E); positions and orders; the proof checker; the embassy page (who contacted us, what was paid).

## 12. Priorities (what gets built first)

Must (the idea does not stand without it)
1. Recursive tree with node kinds, splitting rules, durable/task nodes, peers topic.
2. Reputation and reputation-weighted allowances (money and compute).
3. CPPI risk rules, stop-loss closing a trader and lowering `rho`, take-profit sweep.
4. Mirror oracle and keeper; spot trading on Uniswap v4 (exists) and HatchAMM on Hedera.
5. HatchPerp longs and shorts.
6. News and social research with splitting and debate.
7. Epoch Merkle roots anchored on HCS and ENS, with a proof endpoint.

Should
8. HatchBoard limit/OTC orders and conditional orders.
9. Embassy inbound: A2A card and `get-signal` paid by x402; ENS discovery records.
10. Dashboard: risk, reputation, positions, proofs.

Could
11. HCS-10 inbound, scout and purse buying outside signals, ERC-8004 reputation feedback, MCP server, async ENS names for task nodes.

## 13. Left to the builder

- Exact prompts, topic lists and source queries; epoch length (suggest 20 to 30 minutes for the demo).
- Contract details beyond the rules above (storage layout, events), as long as registry caps are enforced on-chain.
- Which ERC-20 test tokens on Hedera EVM (new mock tokens are fine).
- Choice of Merkle library or a small in-repo implementation.

## 14. Calls I made (for review)

- Durable vs task nodes (5), because Sepolia is too slow to give every short-lived debater a full on-chain identity at once.
- Compute allowance for non-trading agents (6.1, 6.4), so "allowances split down the tree" covers researchers too and keeps us inside free LLM limits.
- CPPI formulas and defaults (6.2) and multiplicative-weights reputation with Brier scoring (6.3).
- Perps on Hedera, not Sepolia (7.2), because the Hedera prize needs an on-Hedera DeFi action and liquidation guarding is one of its examples.
- No funding rate on perps; Merkle for actions only, not identity.

## References

TradingAgents (arXiv 2412.20138), FinCon (arXiv 2407.06567), Multiagent Debate (arXiv 2305.14325), Virtual Agent Economies (arXiv 2509.10147), Magentic Marketplace (arXiv 2510.25779), CPPI, ERC-8004, HCS-10 (hol.org), x402.
