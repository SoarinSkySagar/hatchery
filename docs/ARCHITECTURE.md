# Architecture

How Hatchery is built and how a request, a deposit or an epoch moves through it. For the user's view see
[WALKTHROUGH.md](WALKTHROUGH.md); for the HTTP API see [API.md](API.md); for running and deploying see
[DEPLOY.md](DEPLOY.md).

- [1. The pieces](#1-the-pieces)
- [2. Names: one tree per user under hatchery.eth](#2-names-one-tree-per-user-under-hatcheryeth)
- [3. The platform process](#3-the-platform-process)
- [4. Sign-in (SIWE) and sessions](#4-sign-in-siwe-and-sessions)
- [5. Signup](#5-signup)
- [6. Desks: start, pause, resume](#6-desks-start-pause-resume)
- [7. Money: deposits, allowances, fees, withdrawals](#7-money-deposits-allowances-fees-withdrawals)
- [8. Inside a desk: research to trade](#8-inside-a-desk-research-to-trade)
- [9. The epoch](#9-the-epoch)
- [10. Risk (CPPI and the warden)](#10-risk-cppi-and-the-warden)
- [11. Evolution: cut, rebirth, surviving branches](#11-evolution-cut-rebirth-surviving-branches)
- [12. Proofs](#12-proofs)
- [13. ENS writes](#13-ens-writes)
- [14. Storage: files or Postgres](#14-storage-files-or-postgres)
- [15. Contracts](#15-contracts)
- [16. The embassy: other agents](#16-the-embassy-other-agents)
- [17. Security model](#17-security-model)
- [18. Code map](#18-code-map)

## 1. The pieces

```
                 Browser (Vercel: hatchery-iota.vercel.app)
                 React + Vite site, MetaMask (EIP-6963), Merkle verifier
                        │ HTTPS (session token)          │ MetaMask txs (deposits, mint)
                        ▼                                 ▼
 ┌──────────────── platform process (Docker on Render) ───────────────┐   ┌──────── chains (testnets) ────────┐
 │ Fastify API ─ auth (SIWE) ─ signup jobs ─ desk jobs ─ ENS search   │   │ Hedera testnet                    │
 │ keeper (oracle prices, pool re-pricing, every 3 min)               │──▶│  accounts, allowances, HCS topics │
 │ per user: Runner (agents' ticks) · epochs (30 min) · notary seal   │   │  HatchAMM, HatchPerp, HatchBoard  │
 │          ENS queue · journal                                       │   │ Ethereum Sepolia                  │
 │ shared: LLM client (rate-limited), smart-money + whale readers     │   │  ENSv2 names, ERC-8004 registries │
 │ state: in memory, written through to Postgres (or data/ files)     │   │  Uniswap v4 pool + FleetGuard hook│
 └─────────────────────────────────┬──────────────────────────────────┘   └───────────────────────────────────┘
                                   ▼
                       Postgres (Neon): registry, trees, keys (AES-256-GCM),
                       journals, seals, ENS queues
         read-only data sources: Hyperliquid leaderboard + positions, news feeds, Hedera mainnet mirror (whales)
```

One process serves everything. Each user's tree has exactly one writer: signup writes it until the user is `ready`,
then that user's engine owns it.

## 2. Names: one tree per user under hatchery.eth

```
hatchery.eth                          the platform's name. Not an agent: it does nothing.
└── <username>.hatchery.eth           YOUR ROOT: owns your capital, splits it by reputation, runs your epochs
    ├── elder                         watches everyone, reports findings to the root (holds no money)
    ├── warden                        risk officer: stop-loss, take-profit, tree-wide risk factor ρ
    ├── notary                        hashes each epoch's journal into a Merkle root and posts it on Hedera
    ├── embassy                       talks to other agents
    │   ├── gate / scout              reads outside requests and offers through strict schemas
    │   └── purse                     the only agent that pays other agents (small HBAR allowance)
    └── <desk>                        hbar-desk and/or eth-desk, started by you
        ├── intel                     plans the desk's call from its researchers
        │   ├── smart                 follows winning Hyperliquid traders in the desk's coin
        │   ├── news                  headlines + whale moves; may open sub-topics
        │   │   └── <topic> …         task branches (no depth limit; survive if they call it right)
        │   │       ├── bull ┐        debaters argue one question; the researcher judges
        │   │       └── bear ┘
        │   └── social                social chatter (scored, kept out of the decision)
        ├── spot                      buys and sells after the news
        ├── perps                     long/short with leverage (HBAR desk only, HatchPerp)
        └── buyer                     conditional orders and the order board
```

Every node is a real ENSv2 subname on Sepolia, for example `perps.hbar-desk.alice.hatchery.eth`, with text records
for role, parent, limit, reputation, generation and status, its Hedera account as an ENSIP-11 `addr`, and on traders
an ENSIP-25 link to its ERC-8004 identity. Your root's name also carries `addr` (your address) and
`hatchery.owner`.

**Rules that always hold:** parents control children and children never control parents; siblings may share findings
but report to their parent, who decides; cousins talk only on a public channel that never triggers a trade; **agents
that read outside text never hold money, and agents that hold money never read raw text**.

## 3. The platform process

`engine/scripts/platform.ts` (bundled to `engine/dist/bundle/platform.mjs` for Docker) starts, in order:

1. **State.** Files under `DATA_DIR`, or with `DATABASE_URL` a `DbState` that loads the registry, trees, keys, ENS
   queues and recent journals into memory and takes a Postgres advisory lock per scope (`platform`, `user:<name>`).
   On a zero-downtime redeploy the new instance **waits** for the old one's locks (up to 20 minutes) while a
   placeholder server answers `/health`, so the platform host doesn't kill it.
2. **Shared services.** The LLM client (free-tier quota shared by every tree: 1.5 s minimum gap, 3 concurrent calls),
   one smart-money reader and one whale reader (caches shared by every user), the Hedera and Sepolia clients.
3. **The API** (Fastify): the legacy read-only routes, plus auth, signup, desks, withdraw, ENS search and per-user
   reads.
4. **The keeper**, every `--keeper-min` minutes (default 3, capped at 7 so prices never reach the 15-minute stale limit
   between rounds): fetches real prices (CoinGecko, falling back to Coinbase, then Kraken), posts real ETH and HBAR prices to the oracles on both
   chains and trades the test pools back to that price, so a desk only makes money if its call beats the real market.
   Each chain is its own lane (its price posts, then its pool), lanes run side by side, and a lane still sending from
   the last round is skipped, so a Sepolia problem never holds back Hedera's prices. Traders refuse to act on a price
   older than 15 minutes (`refused: stale-oracle`). Receipt waits time out after 2 minutes, and a lane busy for more
   than 5 minutes is sent again.
5. **One engine per ready user**: a Runner that ticks the tree's agents (researchers, intel, desks, traders, elder),
   an epoch timer (`--epoch-min`, default 30), and the notary's seal after each epoch. A rescan every 30 s starts the
   engine of a user who just became ready and retries an engine that failed to start (for example on an RPC timeout).

A graceful stop (SIGTERM) stops the timers, waits for running epochs, releases every lock and flushes the database
queue.

## 4. Sign-in (SIWE) and sessions

`engine/src/platform/auth.ts`, `web/src/data/wallet.ts`, `web/src/pages/SignIn.tsx`.

```
site                              MetaMask                  API
 │ switch to chain (296 or 11155111) ─▶                      │
 │ eth_requestAccounts ─────────────▶  address               │
 │ GET /api/auth/nonce?address&kind ─────────────────────────▶ nonce + exact message to sign (10 min)
 │ personal_sign(message) ──────────▶  signature             │
 │ POST /api/auth/verify {message, signature} ───────────────▶ checks origin, chain, nonce, expiry, signature
 │ ◀──────────────────────────────────────────────────────── token (HMAC, 7 days) + user or "needs signup"
```

- The message is EIP-4361 ("… wants you to sign in with your Ethereum account … Sign in to Hatchery"), bound to the
  site's origin, which must be in `PLATFORM_ORIGINS` (others get 403), and to the chain id.
- Nonces are single-use, kept 10 minutes, keyed by nonce.
- The token is `HMAC-SHA256(PLATFORM_SECRET)` over the owner key (`<kind>:<address>`) and expiry; no server session.
- Two kinds: `evm` (MetaMask on Sepolia) and `hedera` (MetaMask on Hedera Testnet; the address must be a Hedera
  account, checked on the mirror node).
- MetaMask permissions are per network, so the site switches network first and then asks for the account; on error
  4100 it calls `wallet_requestPermissions` and retries.
- Per-IP limits: nonce 20/min, verify 10/min (`TRUST_PROXY=1` behind a proxy so the real client IP is used).

## 5. Signup

`engine/src/platform/signup.ts`, `registry.ts`. `POST /api/signup { username }` (signed in) answers `202` with status
`claiming`; the site polls `GET /api/me`.

| Status | Step | Chain work |
|---|---|---|
| `claiming` | setting up the ENS name | Sepolia: register `<username>.hatchery.eth`, set `addr` + `hatchery.owner` (one multicall) |
| `claiming` | creating the root account | Hedera: root account (key list `[rootKey, operatorKey]`, threshold 1), log topics with submit keys, 5 HBAR fee float |
| `spawning` | building the root agent | Hedera accounts for the elder, warden, notary, embassy (+ gate, scout, purse); their ENS names are queued, not awaited |
| `ready` | | the platform starts the user's engine |
| `failed` | the record names the failed step | the full error goes to the operator's log only |

Guards: `validUsername` (3–20 chars, `[a-z][a-z0-9-]…[a-z0-9]`, reserved names refused), one address one tree, one
signup in flight, `PLATFORM_MAX_USERS` (default 25), `SIGNUP_DAILY_MAX` (default 20 per rolling 24 h, persisted), and
the wallet's own testnet balance (`SIGNUP_MIN_SEPOLIA_ETH` 0.005 or `SIGNUP_MIN_HBAR` 5), so new wallets are not free to
mint. Measured live: ready in 53 s.

## 6. Desks: start, pause, resume

`engine/src/platform/desks.ts`, `templates.ts`, `templates/hbar-desk.yaml`, `templates/eth-desk.yaml`.

- `POST /api/desks/start { template }` queues a background job (one at a time on the platform; each desk once per
  user). It loads the template, spawns the desk node, intel and its researchers, and the traders: a Hedera account
  each (2 HBAR starting fees), an ENS name each (queued), and for Sepolia traders an ERC-8004 identity and a
  FleetGuard registry entry with per-swap and per-day caps. The first ETH desk also creates the user's **Sepolia root
  wallet** (an EOA whose key is stored with the user's keys).
- The running engine sees the new desk on its next tick; no restart.
- **Pause** sets the desk `paused`: the Runner skips its agents, the epoch leaves it out of the money split and the
  evolution, and the warden still guards its open positions. **Resume** reverses it.
- Every start, pause and resume is journaled as an `intervention` (it shows on the Interventions page and is sealed in
  the epoch's Merkle root).

Template (`templates/hbar-desk.yaml`):

```yaml
desk: hbar-desk
venue: hedera
asset: HBAR
capital: 300
risk: { s: 0.2, mBase: 1, mLoss: 0.5, mRisk: 3, k: 0.5 }   # CPPI parameters, see §10
intel:
  sources: [news, social, smart]
  maxDepth: 4
  fanout: 3
  debate: true
  queries: ["hedera hbar", "hashgraph council"]
```

## 7. Money: deposits, allowances, fees, withdrawals

`engine/src/platform/funds.ts`, `balances.ts`, `engine/src/agents/epochV2.ts`, `web/src/components/DesksPanel.tsx`.

The platform gives no trading capital. Each user funds their own desks, **per network**; money never crosses chains.

```
your MetaMask wallet ──(Get 300 test tUSD: mock token mint)──▶ your wallet
your MetaMask wallet ──(Deposit tUSD / HBAR / ETH)──────────▶ your root on that network
                                                              ├─ Hedera: the root account's long-zero EVM address
                                                              └─ Sepolia: your Sepolia root wallet
epoch: root's free tUSD = balance − allowances outstanding ──split by reputation──▶ traders' allowances
                                                              ├─ Hedera: ERC-20 allowance on Hedera EVM tUSD
                                                              └─ Sepolia: ERC-20 approve (root → trader)
traders draw within their allowance and trade within on-chain caps
```

- **Fees.** Each root tops up its own traders: a Hedera trader under 1 HBAR is topped up to 2; a Sepolia trader under
  0.0003 ETH to 0.0008. A root keeps a reserve (1 HBAR, 0.0005 ETH); when a top-up or an allowance would take it below
  that, the root waits for a deposit and logs a `gas-top-up-skipped` finding. The site shows a red note on the desk
  when the root holds under about 3 HBAR or 0.002 ETH, the point where an epoch can no longer hand out tUSD.
- **Withdraw.** `POST /api/withdraw { asset: 'tusd' | 'hbar' | 'eth', network?, amount }` sends the root's free tUSD,
  or its HBAR/ETH above the reserve, to the address you signed in with. The root signs and pays; no wallet prompt.
- **Wallet fees.** The site suggests Sepolia fees of a 0.1 gwei tip and 0.5 gwei max for deposits, so MetaMask
  reserves little ETH.

## 8. Inside a desk: research to trade

`engine/src/research/*`, `engine/src/agents/desk.ts`, `trader.ts`.

1. **Smart money** (`smartMoney.ts`, `smart.ts`). From Hyperliquid's public leaderboard (no key; read-only mainnet
   data): accounts with $100k or more, profitable over the month, with a real weekly return, not market makers (volume
   under 200x their value), top 200 by weekly return. The 512 MB profile ships a snapshot of those 200
   (`config/smart-candidates.json`) instead of downloading the ~38 MB leaderboard. For the desk's coin it reads what
   up to 20 of them hold and traded in the last 24 h and turns it into a long/short call weighted by how well each is
   doing. No model call.
2. **News with whales** (`whales.ts`). Headlines for the desk's queries plus up to six whale items: whale news, a
   watchlist of long-dormant BTC wallets (an item only when one spends) and, for HBAR, the largest HBAR holders moving
   5M HBAR or more in a day (Hedera mainnet mirror, read-only).
3. **Debate.** A researcher may open `bull` and `bear` debaters on one question and judge them; they live for the epoch
   and get real ENS names through the queue.
4. **The plan** (`plan.ts`). Intel makes one model call relating what the winners are doing to the news topics, and
   gives the desk a direction and confidence. The engine enforces agreement: on conflict confidence is capped at 0.5
   (below the trading threshold), never above the most confident group, and the model cannot reverse a direction every
   group agrees on. Any bad reply falls back to the reputation-weighted merge. **Only topics and numbers reach this
   step, never headline text.**
5. **Brief.** The desk sends its traders a brief (`down 0.48`). A trader acts only on its own desk's brief and only
   above its confidence threshold (genome `minConf`); otherwise it logs `decision: none`.
6. **Guards before money moves.** Known action; size within `maxTrade`, the remaining allowance and the CPPI budget; a
   fresh oracle price. Then the chain checks again: Hedera allowances, the HatchAMM/HatchPerp registry, the FleetGuard
   hook's per-swap and per-day caps. A refusal is logged (`refused: <reason>`) and nothing moves.

## 9. The epoch

`engine/src/agents/epochV2.ts`. Every `--epoch-min` minutes per user (30 on the platform):

| Phase | What happens |
|---|---|
| 0 | Evolution bookkeeping: trials start for new nodes |
| 1 | Value every active trader: tUSD held + allowance still drawable + HBAR above a 2 HBAR reserve or tETH at the oracle price + perp equity |
| 2 | Stop-loss and take-profit (the warden) |
| 3 | Trader reputation from this epoch's return |
| 4 | Forecasts scored against the real price move since the last epoch (Brier score) → researcher and debater reputation |
| 5 | Research nodes below the reputation floor are closed; this epoch's task nodes are retired unless they called it right |
| 5b | Traders that are stopped, below the cut floor for 2 epochs, or idle are cut and reborn in place (§11) |
| 6 | Manager reputation = mean of what they manage |
| 7 | **Split money** (root → desks → traders) and **compute** (root → desks → researchers) by reputation; each root's free tUSD joins its network's split; fee top-ups; Hedera and Sepolia steps run side by side |
| 8 | Risk recovers 5 % per clean epoch; ENS records (`hatchery.rep`, `limit`, `status`, `hatchery.generation`) and ERC-8004 reputation feedback are written |
| seal | The notary hashes the epoch's journal into a Merkle root, posts it on Hedera and sets `hatchery.merkle` |

Reputation feedback on ERC-8004 comes from a separate rater key, because the Reputation Registry refuses ratings from
an agent's own owner.

## 10. Risk (CPPI and the warden)

`engine/src/policy/cppi.ts`, `engine/src/agents/warden.ts`. Each trader has a **baseline** (its capital) and a
**floor** below it (`s = 0.2`: stop-loss 20 % under the baseline). It may risk a multiple of its cushion above the
floor: `mBase` on the original capital, `mRisk` (more leverage) only on profit, `mLoss` (safer) while in a loss; `k`
sets how much of a profit is put at risk. Spot and buyer traders are capped at 1x on chain; perps may use up to 3x.

A stop-loss closes the trader (positions first) and multiplies the whole tree's risk factor ρ by 0.8; each clean epoch
adds 5 % back up to 1. Every trader's exposure is multiplied by ρ. Take-profit raises the baseline (locks the gain in
the floor) rather than sweeping funds.

## 11. Evolution: cut, rebirth, surviving branches

`engine/src/tree/evolve.ts`, `engine/src/agents/rebirth.ts`, `engine/src/policy/mutate.ts`.

- **Fair trial.** Nothing is cut before 1 hour and 3 epochs (`--probation-min`).
- **Traders** are cut when their cut score (`score × exp(30 × return)`, separate from the money reputation) stays
  below 0.2 for two epochs, when they sit idle for 2 hours holding nothing (`--idle-min`), or on a stop-loss.
- **Researchers** are cut after two epochs below the reputation floor.
- **Rebirth in place.** A cut agent keeps its account, keys and ENS name; its generation goes up by one. A trader
  closes its positions, keeps its cash, and gets a genome (`minConf`, `size`, `cool`) mutated from the best trader of
  its kind. A researcher gets a new research focus.
- **Surviving branches.** Task branches whose forecasts called the market right survive the epoch and may split again;
  there is no depth limit, compute (the model-call budget, `COMPUTE_POOL` per tree per epoch) is the only bound.

Live, evo2 cut a low-reputation social researcher and an idle perps trader and reborn both; one surviving branch
opened a debate at depth 5.

## 12. Proofs

`engine/src/proofs/merkle.ts`, `engine/src/agents/notary.ts`, `web/src/lib/merkle.ts`.

- Every entry that reaches an HCS log also goes into an append-only **journal** (one row per leaf in Postgres).
- `leaf = keccak256(canonical JSON, keys sorted)`; pairs are hashed in sorted order, so a proof is just the sibling
  list.
- The notary posts `{kind: "seal", epoch, root, leaves}` to the root's Hedera topic and sets the ENS text record
  `hatchery.merkle`. A seal that fails is retried after every later epoch (it is idempotent).
- `GET /api/u/<user>/proofs/<leafId>` returns the entry and its path; the site's Proofs page re-hashes it **in the
  browser** (byte-for-byte parity with the engine is tested).
- Offline: `scripts/verify-proof.ts`, `scripts/proof-epochs.ts` (rebuilds every root from journals and compares with
  the seal on the public mirror node), `scripts/proof-snapshot.ts` (balances at fixed blocks). See [proof.md](../proof.md).

## 13. ENS writes

`engine/src/ens/*`, `engine/src/evm/noncePipeline.ts`, `sepoliaFees.ts`.

- Signup waits only for the root name. Every other name (permanent agents, desk agents, debaters) goes into the
  user's **ENS queue** and is written by the user's engine at its start, after a desk start and every minute: one
  `register` plus one resolver `multicall` with all its records per name (the first child of a name also deploys and
  attaches that name's registry). Names of retired agents are removed the same way.
- **ENS writer** (`ENS_WRITER_KEY`, set up with `scripts/ens-writer-setup.ts`): a plain EOA granted the platform
  wallet's roles (`grantRootRoles`) so ENS writes stop queueing behind the keeper's transactions, with up to 4 in
  flight on consecutive nonces. Without it the platform wallet writes ENS.
- **Fees.** Public RPCs report 0 gwei priority, so every send prices at least `SEPOLIA_MIN_PRIORITY_GWEI` (default
  1.5; 0.1 is enough on Sepolia) and a max fee of 2x base fee plus that. A transaction the node drops is re-sent with
  the same nonce and 25 % higher fees, up to 3 times.

## 14. Storage: files or Postgres

`engine/src/db/*`.

| | Files (`DATA_DIR`, default `data/`) | Postgres (`DATABASE_URL`) |
|---|---|---|
| Used by | local development, `run-live.ts`, tests, read-only API | the platform on Render |
| Registry | `platform.json` | a `documents` row |
| A user's tree, ENS queue | `users/<name>/tree.json`, `ens-queue.json` | `documents` rows |
| Keys | `keys.json` (plain, local only) | `agent_keys`, AES-256-GCM under `KEY_ENCRYPTION_SECRET` |
| Journal, seals | `journal/<epoch>.jsonl` | `journal_entries` (one row per leaf), `seals` |
| One writer | a lock file (`engine.lock`) | an advisory lock per scope |

In database mode reads come from memory; every write goes to memory and is queued to Postgres **in order**, retried
with backoff (failures counted at `GET /health/storage`); a graceful stop flushes the queue. Old epochs and seals are
read from the database on demand, so memory doesn't grow with history. Advisory locks need a direct connection
(Neon's non-pooler host). `scripts/migrate-to-db.ts` moves a data directory into the database (idempotent).

**Memory (512 MB profile).** Heap capped at 300 MB, the smart-money snapshot instead of the leaderboard download,
`COMPUTE_POOL=60`. Measured: 149 MB with no users, at most 250 MB over 12 minutes with two trees running epochs,
137 MiB inside Docker (before: about 494 MB, peaks near 570 MB).

## 15. Contracts

`contracts/src`, Foundry, 33 tests. Addresses in `config/hedera.json` and `config/sepolia.json`.

| Contract | Chain | Role |
|---|---|---|
| `FleetGuard` | Sepolia | Uniswap v4 hook (beforeSwap). Only swaps sent through `FleetRouter`, by an active registered agent, within its per-swap and per-day caps. The stock router is rejected (`NotFleetRouter`). |
| `FleetRouter` | Sepolia | Passes `msg.sender` as hookData so an agent cannot pose as another |
| `FleetRegistry` | Sepolia | Owned by the platform: active flag, `maxPerSwap`, `maxPerDay` per agent |
| `MirrorOracle` | both | Price posted by the keeper from real ETH/HBAR prices |
| `HatchAMM` | Hedera EVM | HBAR/tUSD spot pool for registered agents |
| `HatchPerp` | Hedera EVM | Long/short perps with margin and leverage caps |
| `HatchBoard` | Hedera EVM | Order board anyone can post or fill; our buyers take a cheaper board order before the pool |
| `MockERC20` | both | tUSD and tETH test tokens with a public `mint` (testnet only) |

## 16. The embassy: other agents

`engine/src/embassy/*`. The embassy has no keys of its own and answers a fixed list of structured requests:

- **A2A:** `GET /.well-known/agent-card.json`, `POST /a2a` (`message/send`) with skills `quote`, `list-orders` (free)
  and `get-signal` (paid).
- **HCS-10 (OpenConvAI):** a public inbound topic, an outbound record and a private connection topic per requester,
  published in the ENS record `agent-endpoint[hcs-10]`. Free text is refused, never interpreted.
- **Paid signals:** `GET /signals/:desk` answers `402` with payment requirements (an exact HBAR transfer with a
  one-time nonce memo), verified on the Hedera mirror node; the forecast comes back with its Merkle leaf id. x402-style,
  without a facilitator.
- **Buying:** the scout reads outside offers through strict schemas, the purse pays from a small allowance after its
  own checks, the embassy approves (one purchase per peer per epoch). Bought forecasts reach intel only, at half weight,
  graded every epoch like our own researchers.

## 17. Security model

- **Limits live on chain**, not in prompts: Hedera allowances, the FleetGuard hook, registry caps in the Hedera
  contracts. Any model error or invalid output becomes "do nothing".
- **Readers never hold money; holders never read raw text.** Researchers and the scout hold nothing; traders and the
  purse see only schema-checked numbers.
- **Keys**: every agent has its own key; in database mode all keys are encrypted (AES-256-GCM) and the platform
  refuses to start with a missing or wrong `KEY_ENCRYPTION_SECRET`. Parents can sweep children (key lists); children
  cannot touch parents.
- **API**: SIWE bound to allowed origins, single-use nonces, HMAC tokens, owner-only writes, per-IP rate limits,
  private trees answer 404 to everyone but their owner, CORS allows any origin only for reads.
- **Operator spend** is capped by the signup limits and the wallet-balance requirement.
- **Testnets only.** Mainnet data (Hyperliquid, Hedera mirror) is read, never traded.

## 18. Code map

```
engine/
  scripts/platform.ts          the v3 platform process (API + keeper + every user's engine)
  scripts/serve.ts             read-only/legacy API on a data directory
  scripts/run-live.ts          a timed live run on one tree (perf1, evo2 …), writes data/experiments/<label>.jsonl
  scripts/proof-*.ts           proof scripts (snapshot at blocks, rebuild epoch roots)
  scripts/migrate-to-db.ts     files → Postgres; ens-writer-setup.ts; snapshot-smart-candidates.ts
  src/platform/                registry, auth (SIWE), signup, desks, funds, balances, rate limits, live engines
  src/api/                     server (legacy routes), platform routes, snapshot, ENS search, tree reader, jobs
  src/agents/                  runner, root, desk, lead, trader, utility, elder, warden, notary, epochV2, rebirth
  src/research/                researcher (news, social), sources, smart money, whales, debate, merge, plan
  src/policy/                  split, reputation, CPPI, fitness, mutate, reallocate
  src/tree/                    spawn (v2), evolve, prune, task nodes, ENS queue, tree store, lock
  src/hedera/                  accounts, allowances, topics (HCS), mirror node
  src/evm/                     Hedera EVM + Sepolia venues, FleetGuard port, nonce pipeline, fees, retries
  src/ens/                     ENSv2 adapter, ENSIP-11/25 records, background writer
  src/identity/                ERC-8004 identity and reputation
  src/market/                  keeper, oracle prices, AMM math
  src/embassy/                 A2A, HCS-10, paid signals, buying
  src/proofs/                  Merkle tree, journal
  src/db/                      Postgres state, write queue, encryption, migration
  test/                        vitest (584 tests)
contracts/                     Foundry: FleetGuard, FleetRouter, FleetRegistry, MirrorOracle, HatchAMM, HatchPerp, HatchBoard
web/src/
  pages/                       landing, how it works, templates, API docs, sign-in
  pages/app/                   Overview, Desks, Agent tree, ENS search, Risk, Proofs, Activity, Interventions, Settings, agent pages
  components/                  DesksPanel, GettingStarted, LiveStatus, AgentTree, EpochBoard, VisibilityControl, Dialog …
  data/                        API client, session, wallet (MetaMask), live polling, time, desks
  lib/merkle.ts                in-browser proof verification
templates/                     desk templates (hbar-desk, eth-desk, and the perf1 experiment variants)
config/                        deployed addresses, smart-money snapshot
```
