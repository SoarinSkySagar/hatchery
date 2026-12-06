# Hatchery

A money-earning tree of AI agents that divides its own labour and improves itself. You give the engine capital; a root agent splits the job "grow this capital" into smaller and smaller jobs: desks that trade, research agents that read news, follow the traders who are winning right now and watch the oldest whales, debaters that argue a call, and an embassy that talks to other agents. Every epoch the tree cuts the decision makers that keep doing badly, rebirths each one as a mutated experiment, and lets research branches that called the market right live on and grow deeper. Every layer has written rules, every spending limit is enforced by a chain, every agent is named in ENS, and every decision can be proven afterwards with a Merkle root.

Built for ETHGlobal Agentic Markets with **Hedera**, **ENS** and **Uniswap**. Testnets only (Hedera testnet, Ethereum Sepolia), no real funds.

## The idea in one picture

```
hatchery.eth                      ROOT: owns the capital, splits it by reputation, runs epochs
├── elder                         watches everyone, reports to the root
├── warden                        risk officer: stop-loss and take-profit, tree-wide risk factor
├── notary                        hashes each epoch into a Merkle tree and anchors the root
├── embassy                       the outside world: gate (inbound), scout, purse
└── <desk>                        a job the user switches on (hbar-desk, eth-desk)
    ├── intel                     plans the desk's call from smart money and news
    │   ├── smart                 follows the winning traders in the desk's coin (Hyperliquid)
    │   ├── news                  reads news and whale moves  ┐ share findings on a peers topic
    │   │   └── <topic> ...       sub-researchers             │ (branches that call it right survive
    │   │       └── <topic> ...   ... no depth limit          │  and split again; compute is the only bound)
    │   │       ├── bull          debaters argue one question; the researcher judges
    │   │       └── bear
    │   └── social                reads social (runs, scored, not in the decision) ┘
    ├── spot                      buy and sell after the news
    ├── perps                     long and short positions (Hedera EVM)
    └── buyer                     acquire tokens at set prices: conditional orders and the order board
```

Rules that always hold: parents control children and children never control parents; siblings may share findings but report to their parent, who decides; cousins talk only on a public channel that never triggers a trade; **readers never hold money and holders never read raw text**.

## How money is governed

- **Capital goes down the tree by reputation.** Every agent has a reputation. Traders gain it from profit, researchers and debaters from forecasts that called the real price move (Brier score). Each epoch a parent splits money, and the model-call budget, among its children in proportion to reputation. See [`engine/src/policy/split.ts`](engine/src/policy/split.ts), [`reputation.ts`](engine/src/policy/reputation.ts) and [`engine/src/agents/epochV2.ts`](engine/src/agents/epochV2.ts).
- **Risk tiers per trader (CPPI).** Safe on the original capital; only part of a profit is risked, with more leverage; even safer in a loss; a required stop-loss; an optional take-profit. See [`engine/src/policy/cppi.ts`](engine/src/policy/cppi.ts). A stop-loss closes the trader (positions first) and cuts the whole tree's risk factor by 20 %; clean epochs restore 5 % ([`engine/src/agents/warden.ts`](engine/src/agents/warden.ts)).
- **Limits live on-chain.** Hedera allowances, the Uniswap v4 `FleetGuard` hook, and registry checks inside our Hedera contracts. A prompt can say anything; the chain refuses.
- **Weak decision makers are cut, and every cut is an experiment.** After a fair trial (1 hour and 3 epochs), a trader is cut when its cut score (`score x exp(30 x return)`, separate from the money rep) stays below 0.2 for two epochs, when it sits idle for 2 hours holding nothing, or when it hits its stop-loss; a researcher is cut after two epochs below the reputation floor. A cut agent is reborn in place (same account, keys and ENS name; generation + 1): a trader closes its positions, keeps its cash and gets a genome (`minConf`, `size`, `cool`) mutated from the best trader of its kind; a researcher gets a new research focus. See [`engine/src/tree/evolve.ts`](engine/src/tree/evolve.ts) and [`engine/src/agents/rebirth.ts`](engine/src/agents/rebirth.ts).
- **P&L is meaningful.** A keeper posts real ETH and HBAR prices to oracles on both chains and trades our pools back to the real price ([`engine/src/market/keeper.ts`](engine/src/market/keeper.ts)), so a desk only makes money if its reading of the news beats the real market.

## How a desk decides

1. **Smart money** ([`engine/src/research/smartMoney.ts`](engine/src/research/smartMoney.ts), [`smart.ts`](engine/src/research/smart.ts)). From Hyperliquid's public leaderboard (no key): accounts of $100k or more, profitable over the month, with a real weekly return, that are not market makers (volume under 200x their value); the top 200 by weekly return. For the desk's coin it reads what up to 20 of them hold and what they traded in the last 24 h, and turns that into a long/short call weighted by how well each is doing. No model call; scored and evolved like every researcher.
2. **News with whales** ([`engine/src/research/whales.ts`](engine/src/research/whales.ts)). The news researcher reads headlines for the desk's queries plus up to six whale items: whale news, a watchlist of long-dormant BTC wallets (an item only when one spends) and, for HBAR desks, the largest HBAR holders moving 5M HBAR or more in a day.
3. **The plan** ([`engine/src/research/plan.ts`](engine/src/research/plan.ts)). Intel makes one model call that relates what the winners are doing to the news topics (which news could explain their moves, do they agree?) and gives the desk's direction and confidence. The engine sets agreement itself: on conflict confidence is capped at 0.5 (below the trading threshold), never above the most confident group, and the model cannot reverse a direction every group agrees on. Any bad reply falls back to the reputation-weighted merge. The reasoning goes into the journal, so it is sealed with the epoch. Only topics and numbers reach this step, never headline text.

## Where each sponsor's technology is used

| | What | Where |
|---|---|---|
| **Hedera** | Parent-controlled accounts (key list of child and parent), HBAR and tUSD allowances, HCS topics with submit keys (who may post where), an HCS log of every decision and Merkle root, HatchAMM spot pool, **HatchPerp** long/short perps, HatchBoard order board, paid signals checked on the mirror node (x402-style) | [`engine/src/hedera/`](engine/src/hedera), [`contracts/src/HatchAMM.sol`](contracts/src/HatchAMM.sol), [`HatchPerp.sol`](contracts/src/HatchPerp.sol), [`HatchBoard.sol`](contracts/src/HatchBoard.sol), [`engine/src/embassy/`](engine/src/embassy) |
| **ENS** | ENSv2 on Sepolia: one subname per agent (`perps.hbar-desk.hatchery.eth`) with role, parent, limit, reputation, Hedera address (ENSIP-11), ERC-8004 link (ENSIP-25), agent endpoints; `hatchery.merkle` holds the latest epoch root; the embassy publishes an A2A agent card | [`engine/src/ens/`](engine/src/ens), [`engine/src/tree/spawnV2.ts`](engine/src/tree/spawnV2.ts), [`engine/src/embassy/embassy.ts`](engine/src/embassy/embassy.ts) |
| **Uniswap** | A v4 hook, `FleetGuard`, that lets only registered, active agents swap, through our router, within per-swap and per-day caps; a keeper-driven full-range pool on the real ETH price. See [`FEEDBACK.md`](FEEDBACK.md) | [`contracts/src/FleetGuard.sol`](contracts/src/FleetGuard.sol) (rule at lines 54 to 76), [`FleetRouter.sol`](contracts/src/FleetRouter.sol), [`contracts/test/FleetGuard.t.sol`](contracts/test/FleetGuard.t.sol), [`config/sepolia.json`](config/sepolia.json) |

Agent identity also uses ERC-8004 on Sepolia: every trader is registered and linked to its ENS name, and each epoch its return is posted to the ERC-8004 **Reputation Registry** from a separate funded rater key (the registry refuses ratings from an agent's own owner). Short-lived research and debate agents also get real ENS names (`bull-….news.intel.hbar-desk.hatchery.eth`), registered by a background queue so slow Sepolia transactions never stall an agent, and removed when the epoch retires them.

## Proofs

Every entry that reaches an HCS log also goes into an append-only journal. When an epoch ends the notary hashes the journal into a Merkle tree (keccak256, sorted pairs), posts the root to the root's Hedera log and sets the ENS record `hatchery.merkle`. `GET /api/proofs/:leafId` returns a path; the dashboard's **Proofs** page re-hashes the decision and checks the path **in your browser** ([`web/src/lib/merkle.ts`](web/src/lib/merkle.ts), tested for byte-for-byte parity with the engine). Script: `pnpm -C engine tsx scripts/verify-proof.ts e3-12`.

**A run's result, proven:** [`proof.md`](proof.md) shows the 4.86-hour perf1 run (+$2.38 on $1,296.11, +0.18 %) with every trader's balance read from Hedera and Sepolia at the start and end blocks, the money the tree moved at each epoch, all 20 epoch roots checked against their seal messages on Hedera, and a Merkle proof plus an explorer link for each of the 79 trades. [`scripts/proof-snapshot.ts`](engine/scripts/proof-snapshot.ts) and [`scripts/proof-epochs.ts`](engine/scripts/proof-epochs.ts) reproduce it.

## Talking to other agents

The embassy has no keys of its own and answers a fixed list of structured requests, so nothing an outside agent sends can reach an agent that moves money.

**Inbound (other agents contact us)**
- **A2A:** `GET /.well-known/agent-card.json` and `POST /a2a` (`message/send`) with skills `quote`, `list-orders` (free) and `get-signal` (paid).
- **HCS-10 (OpenConvAI):** the gate has a public inbound topic, an outbound record and a private connection topic per requester, with the topic memos the standard prescribes ([`engine/src/embassy/hcs10.ts`](engine/src/embassy/hcs10.ts)). The inbound topic is published in the ENS record `agent-endpoint[hcs-10]` on `embassy.hatchery.eth`. Free text is refused, never interpreted.
- **Paid signals:** `GET /signals/:desk` answers `402` with payment requirements (an exact HBAR transfer to the root carrying a one-time nonce as memo); the payment is verified on the Hedera mirror node and the desk's latest forecast comes back with the Merkle leaf id that proves it was published. This follows the x402 flow but verifies payment directly instead of through a facilitator.
- **Order board:** anyone can post or fill orders on `HatchBoard`; our agents are additionally capped by the registry, and our buyers take a cheaper board order before using the pool.

**Outbound (we buy from other agents)** ([`engine/src/embassy/buy.ts`](engine/src/embassy/buy.ts)). Three embassy children that never talk to each other directly, with the embassy deciding:
- the **scout** is the only agent that reads outside text, through strict schemas (a 402 offer must be an account id, an amount and a nonce; a signal must be an exact forecast with no extra field);
- the **purse** is the only agent that pays, from a small HBAR allowance, and re-checks every order itself (allowlisted payee, price cap, allowance);
- the **embassy** approves and orders, one purchase per peer per epoch.

Bought forecasts are read by intel only, at half the weight of an own researcher scaled by our grade of that peer, and each peer is graded against the real price move every epoch like our own researchers. They never reach a trader directly.

## Run it

```bash
pnpm install
cp .env.example .env            # your own testnet keys (never committed)
pnpm -C engine exec vitest run  # unit tests, no network
cd contracts && forge test      # contract tests (see the note on contracts/lib below)
pnpm -C engine tsx scripts/serve.ts            # API on :8787 (ACTIONS=off for read-only)
npm --prefix web install && npm --prefix web run dev   # dashboard on :5173
```

**Hosted site and the API in Docker.** The site is on Vercel at <https://hatchery-iota.vercel.app> (it reads `http://localhost:8787` by default; add `?api=<url>` to read another backend's public trees, remembered in your browser; sign-in, signup and the session token always go to the API the site was built for, `VITE_API_URL`). Run the read-only API as a container (code only in the image; the data directory is mounted read-only and nothing secret is passed):

```bash
docker build -t hatchery-api .
docker run -d --name hatchery-api -p 8787:8787 -v "$PWD/data:/data:ro" \
  -e HEDERA_OPERATOR_ID=0.0.xxxx -e SEPOLIA_RPC_URL=https://... hatchery-api
```

Live run: `scripts/run-live.ts --hours 5 --epoch-min 10 [--probation-min 60] [--idle-min 120] --label perf2` (prints REPORT and EPOCH lines with cut, reborn, survived and deepest; results in `data/experiments/<label>.jsonl`). Add a researcher to a live desk: `scripts/add-researcher.ts smart <desk>...`. Other live scripts: `scripts/spawn-desks.ts hbar-desk eth-desk`, `scripts/keeper.ts`, `scripts/demo-v2.ts <desk> [--names]`, `scripts/hcs10-gate.ts` with `scripts/hcs10-client.ts`, `scripts/peer-server.ts` with `scripts/embassy-setup.ts`. One engine process at a time may write the data directory (a lock enforces it).

**Run the platform (v3, one tree per user).** One process serves the API (the legacy read-only routes plus sign-in, signup and `/api/u/<username>/...`), runs the keeper, the signup jobs and every ready user's engine (runner, epochs, seals):

```bash
pnpm -C engine tsx scripts/platform.ts --epoch-min 30 --keeper-min 3
```

It needs the usual `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY`, `SEPOLIA_RPC_URL`, `SEPOLIA_ROOT_KEY`, `ENS_PARENT_NAME` (the platform name, `hatchery.eth`), the `LLM_*` settings, and `PLATFORM_SECRET` (signs the session tokens; any long random string). `HOST`, `PORT`, `API_URL` and `DATA_DIR` work as for `serve.ts`. `PLATFORM_ORIGINS` lists the sites allowed to sign in (comma-separated; default `http://localhost:5173,http://127.0.0.1:5173,https://hatchery-iota.vercel.app`): the sign-in message is bound to the site's origin, and other origins get 403. Signups cost the operator (a 5 HBAR fee float for the root, Sepolia gas for the ENS name and an engine each; every desk a user starts later costs 2 HBAR per Hedera trader plus Sepolia gas for its agents' ENS names and ERC-8004 entries; users fund their own desks by depositing test tUSD), so they are capped: `PLATFORM_MAX_USERS` (default 25 users), `SIGNUP_DAILY_MAX` (default 20 new signups per rolling 24 h, kept in `platform.json`), one signup in flight at a time, and the wallet must hold its own testnet funds, `SIGNUP_MIN_SEPOLIA_ETH` (default 0.005) for MetaMask on Sepolia or `SIGNUP_MIN_HBAR` (default 5) for Hedera. Set `TRUST_PROXY=1` only when the API runs behind a reverse proxy, so the per-IP rate limits (nonce 20/min, verify 10/min, signup 3/hour, withdraw 10/hour, desk start/pause/resume 20/hour, ENS search 60/min) see the client's address. The registry is `data/platform.json`; each user's tree lives in `data/users/<username>/`. Do not run another engine process on the same data directory.

**Platform state in Postgres (`DATABASE_URL`).** With `DATABASE_URL` set, the platform keeps all its state in Postgres instead of `data/`: the registry, each user's tree, ENS queue and journal (one row per Merkle leaf, so proofs verify exactly as before), the epoch seals, and the agent keys and rater key, encrypted with AES-256-GCM under `KEY_ENCRYPTION_SECRET` (64 hex characters, `openssl rand -hex 32`; required with `DATABASE_URL`, and the platform refuses to start without it or with the wrong one; keep a copy, the keys cannot be read without it). Neon works, including its pooled URL with `?sslmode=require`. The tables are created on start. The platform loads what its engines need at start (the registry, trees, keys, ENS queues, and the journal of the current and recent unsealed epochs) and serves reads from memory; every write goes to memory and is queued to the database in order (retried with backoff; failures are logged and counted at `GET /health/storage`), and a graceful stop flushes the queue. Older epochs and seals are read from the database when the API asks for them, so memory does not grow with history. One platform per database: each scope (`platform`, `user:<name>`) is held by a Postgres advisory lock for the process's life, and a second platform on the same database refuses to start. Without `DATABASE_URL` the files work exactly as before (local development, `run-live.ts`, tests, the read-only API). To move an existing data directory into the database, stop the platform and run `pnpm -C engine tsx scripts/migrate-to-db.ts [--data <dir>]` (idempotent: rows already there are kept; it prints counts only; `--overwrite` replaces documents and keys with the files).

**ENS names in the background, and the ENS writer (`ENS_WRITER_KEY`).** Signup waits for one ENS step only: `<username>.hatchery.eth` and its owner records (sent together), then the Hedera root account, topics and agent accounts, and the user is `ready`. The ENS names of the elder and the permanent agents, and later of each desk's agents, are queued in the user's ENS queue (a document in the database in database mode) and written in the background by the user's engine (at its start, after a desk start and every minute): each name is one `register` and one resolver `multicall` with all its text and addr records (the first child of a name adds the deployment and attachment of its registry); a desk's ERC-8004 identities are still minted at once, and their ENSIP-25 link joins the trader's queued records. Set `ENS_WRITER_KEY` (a plain EOA, no EIP-7702 delegation) to have it sign every ENS write instead of the delegated platform wallet (`SEPOLIA_ROOT_KEY` keeps the keeper, FleetGuard registry and ERC-8004 writes, and still owns every name): ENS writes then no longer wait behind those, and up to 4 go out at once with consecutive nonces. Set it up once with `pnpm -C engine tsx scripts/ens-writer-setup.ts --dry-run` (prints the plan), then without `--dry-run`: it takes `ENS_WRITER_KEY` or generates a key into the data directory (an encrypted database secret in database mode; stop the platform first there), tops it up to `--fund` Sepolia ETH (default 0.05) from the platform wallet, grants it the roles the platform wallet administers on hatchery.eth's registry, every user and agent registry and their resolver (`grantRootRoles`, printing each transaction hash; idempotent), and checks by simulation that the writer can register a name and write records. The platform uses the writer only after checking those roles at start; otherwise the platform wallet writes ENS as before. Every Sepolia send prices at least `SEPOLIA_MIN_PRIORITY_GWEI` (default 1.5) of priority fee and 2x the base fee plus that as max fee (public RPCs report 0 gwei), and a transaction the node dropped is sent again with the same nonce and 25% higher fees, up to 3 times.

**Desks (the owner starts and pauses them).** Signup builds the root agent and its permanent agents (elder, warden, notary, embassy) but no desk. On the dashboard's Overview the owner sees two desks and starts, pauses and resumes them: the **HBAR desk** (`hbar-desk`: HatchAMM spot, HatchPerp perps and HatchBoard orders on Hedera Testnet) and the **ETH desk** (`eth-desk`: the tETH/tUSD Uniswap v4 pool on Ethereum Sepolia, guarded by the FleetGuard hook). A start is a background job (one at a time on the platform, each desk at most once per user); the running engine picks the desk up without a restart. A paused desk does no research and no trading and is left out of the money split and the evolution, while the warden's stop-loss still guards its open positions. `GET /api/u/<username>/desks` (public unless the tree is private) lists both with their status and where their money goes; `POST /api/desks/start|pause|resume { template }` (signed in, owner only).

**Funding a desk (deposit model).** The platform gives no capital: each user funds their own desks, per network, and money never crosses chains. The HBAR desk is funded from the user's Hedera root account (its long-zero EVM address): tUSD on Hedera for trading and HBAR for fees. The first ETH desk start makes the user their own Sepolia root wallet (its key kept with the user's keys, encrypted in database mode): Sepolia tUSD (the mock token of `config/sepolia.json`) for trading and Sepolia ETH for gas go there. The Desks panel uses MetaMask on the right network (Hedera Testnet 296 or Sepolia 11155111) to mint 300 test tUSD (the mock tokens' public `mint`) and send tUSD and HBAR or ETH to that address. At the next epoch each root's free tUSD (its balance minus the allowances it has outstanding) joins its own network's money split and reaches that network's traders as allowances; each root pays its traders' fees (a Hedera trader under 1 HBAR is topped up to 2; a Sepolia trader under 0.0003 ETH to 0.0008; a root that would fall under its reserve of 1 HBAR or 0.0005 ETH waits for a deposit and logs a finding). `GET /api/u/<username>/funds` shows the Hedera balances; `POST /api/withdraw { asset: 'tusd' | 'hbar' | 'eth', network?, amount }` (signed in, owner only; tUSD names its network) sends a root's free tUSD, or its HBAR or ETH above the reserve, back to the owner's own address.

**ENS search and visibility.** Every agent name is a real ENS subname on Sepolia, so the dashboard's "ENS search" tab (`/app/search`, signed in or not) searches the names of every public tree on the platform: `GET /api/ens/search?q=<text>` (2-100 characters of `a-z 0-9 . -`, substring match, best matches first, at most 50 with `truncated`) and `GET /api/ens/name/<name>` (the agent, its subtree, its on-chain ENS records read through the Universal Resolver and a link to the ENS app). A tree is public by default; its owner can make it private from the Overview (`POST /api/me/visibility { visibility }`, signed in). A private tree is hidden from search and from every `/api/u/<username>/...` and `/api/users/<username>` read for everyone but its owner, who gets 404 exactly as for an unknown user; its ENS names and records stay public on chain. Search and name lookups share a per-IP limit of 60/min; trees are cached 30 s and ENS records 60 s.

**Deploy the platform on Render (512 MB).** The `Dockerfile` builds the platform compiled to JavaScript (`pnpm -C engine run build` → `engine/dist/bundle/platform.mjs`, no `tsx` at run time) with production dependencies only, and runs a demo profile by default: heap capped at 300 MB (`NODE_OPTIONS=--max-old-space-size=300`), smart money from the shipped snapshot `config/smart-candidates.json` (`SMART_CANDIDATES`; refresh it with `scripts/snapshot-smart-candidates.ts`) instead of the ~38 MB leaderboard download, and `COMPUTE_POOL=60` model calls per tree per epoch. Measured on Dec 6: 149 MB for a fresh deployment (0 users), 250 MB at most over 12 minutes with two users' trees running epochs, 137 MiB inside Docker with a 512 MB limit; before these changes it took about 494 MB (peaks near 570 MB). `render.yaml` describes the service: the Starter plan (the free plan sleeps after 15 minutes, which stops the agents), the state in Postgres (`DATABASE_URL`, for example a Neon database, and `KEY_ENCRYPTION_SECRET`, both secrets), and the other secrets to fill in on Render's dashboard. Render wipes the container's filesystem on every restart and redeploy, so the container keeps nothing on disk and needs no disk; without `DATABASE_URL` it would need a persistent disk at `/data` (the commented block in `render.yaml`), or users' trees and keys are lost on the next restart. After deploying, set `API_URL` to the service's URL, rebuild the site with `VITE_API_URL` pointing at it, and keep the site's origin in `PLATFORM_ORIGINS`. Never run a second platform (for example a local one) with the same keys while the Render one runs.

`contracts/lib` (Uniswap v4 template dependencies) is not committed. Recreate it from <https://github.com/uniswapfoundation/v4-template>: clone with `--recurse-submodules`, run `git submodule update --init --recursive` inside `lib/uniswap-hooks/lib/v4-periphery` and `lib/uniswap-hooks/lib/v4-core`, then copy `lib/` into `contracts/lib`.

## Layout

```
engine/      TypeScript engine, tests (vitest), live scripts
contracts/   Foundry: FleetGuard hook, registry, router, MirrorOracle, HatchAMM, HatchPerp, HatchBoard
web/         Vite + React + Three.js site and live dashboard (tree, risk, proofs, activity)
templates/   Desk templates (hbar-desk, eth-desk, and price-context / bold variants)
config/      Deployed addresses (Hedera testnet, Sepolia)
docs/        Design specs (v1, v2, tree evolution, smart money), build plans, verified notes, the perf1 proof data
```

## Timeline, stated plainly

The first design spec, build plan and the website were drafted on Dec 3 before the hackathon opened (about 5 to 6 pm IST). The engine, contracts, agents and everything in the v2 design (recursive tree, reputation, risk rules, perps, research, proofs, embassy, tree evolution, smart money) were written after it opened. Every commit carries the real time it was made; no date was set by hand. On Dec 5 the first v2 commits (Dec 5, 01:44 to 10:17 IST) were regrouped into one commit per area, so several of those land minutes apart; the original 23 commits are kept on a local `v2-backup` branch. Everything after that was committed as it was built.

## Honest limits

- Testnets only; token prices come from a keeper, not a market. Pool depth is small (the Hedera pool holds about $14 of HBAR), so trades must be small.
- Take-profit raises the trader's baseline (locks the gain in the floor) rather than sweeping funds; a stopped trader's remaining funds stay frozen in its account.
- Short-lived research and debate agents live inside their durable host's chain identity (they hold no money and sign through their host); their ENS names are registered in the background, so a name can lag its agent by a few minutes.
- Payments for signals are verified on the mirror node, not through an x402 facilitator.
- Free LLM tiers (Gemini, Groq fallback) rate-limit; any model error or invalid output becomes "do nothing".
- Smart money for HBAR is thin: only 3 to 5 of the top 200 Hyperliquid accounts hold HBAR, so those desks get low-confidence smart-money calls. The data is read from Hyperliquid mainnet; nothing is traded there.
- Results so far are small and within noise: perf1 made +0.18 % in 4.86 hours while HBAR rose 3.8 % and ETH fell 2.2 %. Tree evolution and smart money were added after it and have only had short live checks.
- Epochs with slow Sepolia writes (ENS records, ERC-8004 ratings) can take longer than a 5-minute slot; the next one then starts late. Stopping a run with a signal can end it before its final report (a run that ends on its own timer is clean).
