# Hatchery

# Tracks

- [ENS](ens.md)
- [Uniswap](uniswap.md)
- [Hedera](hedera.md)

**Your own tree of AI agents that trades, researches, and improves itself, under rules the chain enforces.**

Sign in with MetaMask, pick a username, and you get `you.hatchery.eth`: a root agent with its own Hedera account and a
permanent staff (an elder that watches, a warden for risk, a notary for proofs, an embassy for other agents). Start an
**HBAR desk** (Hedera) or an **ETH desk** (Uniswap v4 on Sepolia), deposit test money, and the root splits the job
"grow this capital" into smaller jobs: researchers that read news, follow the traders who are winning right now and
watch the oldest whales, debaters that argue a call, and traders that act on it. Every epoch the tree pays its agents by
reputation, cuts the ones that keep doing badly and rebirths each as a mutated experiment, and seals every decision
into a Merkle root on Hedera.

Built for ETHGlobal Agentic Markets with **Hedera**, **ENS** and **Uniswap**. Testnets only (Hedera testnet, Ethereum
Sepolia): no real funds.

| | |
|---|---|
| **Site** | <https://hatchery-iota.vercel.app> |
| **API** | <https://hatchery-platform-v3.onrender.com> ([API.md](docs/API.md)) |
| **Docker image** | `soarinskysagar/hatchery-platform:latest` |
| **Result** | perf1: **+$2.38 on $1,296.11 (+0.18 %) in 4.86 h**, 79 on-chain trades, 20 of 20 epoch roots verified on Hedera ([below](#results-the-perf1-run)) |

> **A note for the demo: you will rarely see a trade happen live.** Hatchery is slow on purpose. Researchers report
> every few minutes, intel plans, the desk briefs its traders, and a trader acts **only when it is confident**; most
> of the time it logs "not confident enough" and holds. Money reaches the traders only at an epoch (every 30 minutes),
> and the tree only learns across epochs. In perf1, 13 traders made **9,974 decisions in 4.86 hours and 79 of them
> (0.8 %) were trades**: about one trade per trader every 48 minutes. A few minutes of demo shows the research, the
> plans, the briefs and the "hold" decisions; the trades, the cuts and the rebirths need hours. That is why the trades
> are shown afterwards, each with its on-chain transaction and Merkle proof, in [proof.md](proof.md).

![The agent tree of a signed-in user, live](docs/screenshots/06-tree.png)

## Contents

- [How it looks](#how-it-looks)
- [How it works](#how-it-works)
- [How the tree improves itself](#how-the-tree-improves-itself)
- [How ENS names Hedera agents](#how-ens-names-hedera-agents)
- [Results: the perf1 run](#results-the-perf1-run)
- [How money is governed](#how-money-is-governed)
- [How a desk decides](#how-a-desk-decides)
- [Where each sponsor's technology is used](#where-each-sponsors-technology-is-used)
- [Proofs](#proofs)
- [Talking to other agents](#talking-to-other-agents)
- [Run it](#run-it)
- [Repository and docs](#repository-and-docs)
- [Timeline, stated plainly](#timeline-stated-plainly)
- [Honest limits](#honest-limits)

## How it looks

A full step-by-step guide with every screen is in **[docs/WALKTHROUGH.md](docs/WALKTHROUGH.md)**. In short:

| 1. Sign in with MetaMask (Sepolia or Hedera) | 2. Overview: getting started, desks, funding |
|---|---|
| ![Sign in](docs/screenshots/03-signin.png) | ![Overview](docs/screenshots/04-overview.png) |
| **3. Desks: money free, allocated, and per trader** | **4. Activity: what each agent did, in your time zone** |
| ![Desks](docs/screenshots/05-desks.png) | ![Activity](docs/screenshots/07-activity.png) |
| **5. Risk: floors, cushions, the tree's risk factor** | **6. Proofs: verify any decision in your browser** |
| ![Risk](docs/screenshots/09-risk.png) | ![Proofs](docs/screenshots/10-proofs.png) |
| **7. ENS search across every public tree** | **8. An agent's live ENS records and limits** |
| ![ENS search](docs/screenshots/11-ens-search.png) | ![Agent](docs/screenshots/12-agent.png) |

1. **Sign in.** MetaMask signs a one-time Sign-In with Ethereum message bound to the site (no gas).
2. **Pick a username.** `<username>.hatchery.eth` is registered on Sepolia ENS and recorded against your address; your
   root gets its own Hedera account and permanent agents (about a minute).
3. **Start a desk.** HBAR desk or ETH desk; nothing starts by itself. Its agents are created and start working.
4. **Fund it** with MetaMask: *Get 300 test tUSD* (mock token), *Deposit tUSD* (trading capital) and *Deposit HBAR/ETH*
   (fees), on the desk's own network.
5. **The next epoch** (every 30 minutes) hands the deposited tUSD to your traders by reputation.
6. **Watch** the live tree, activity, risk, interventions and proofs. Pause, resume or withdraw at any time.

## How it works

```
hatchery.eth                          the platform's name: not an agent, it does nothing
└── alice.hatchery.eth                YOUR ROOT: owns your capital, splits it by reputation, runs your epochs
    ├── elder                         watches everyone, reports findings to the root
    ├── warden                        risk officer: stop-loss and take-profit, tree-wide risk factor
    ├── notary                        hashes each epoch into a Merkle tree and anchors the root on Hedera
    ├── embassy                       the outside world: gate (inbound), scout, purse
    └── <desk>                        a job you switch on: hbar-desk (Hedera) or eth-desk (Uniswap, Sepolia)
        ├── intel                     plans the desk's call from smart money and news
        │   ├── smart                 follows the winning traders in the desk's coin (Hyperliquid)
        │   ├── news                  reads news and whale moves     ┐ share findings on a peers topic
        │   │   └── <topic> …         sub-researchers                │ (branches that call it right survive
        │   │       ├── bull          debaters argue one question;   │  and split again; compute is the
        │   │       └── bear          the researcher judges          │  only bound on depth)
        │   └── social                reads social (scored, not in the decision) ┘
        ├── spot                      buys and sells after the news
        ├── perps                     long and short positions (Hedera EVM)
        └── buyer                     acquires tokens at set prices: conditional orders and the order board
```

Rules that always hold: parents control children and children never control parents; siblings may share findings but
report to their parent, who decides; cousins talk only on a public channel that never triggers a trade; **readers never
hold money and holders never read raw text**.

One platform process (Docker on Render, state in Postgres) serves the API, runs the price keeper, runs signups and desk
starts as background jobs, and runs every user's engine: a runner that ticks the agents, an epoch every 30 minutes,
and the notary's seal. The site (Vite + React on Vercel) talks to it with a session token and sends deposits straight
from MetaMask. The full design, with sequence diagrams for sign-in, signup, deposits and the epoch, is in
**[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

**An epoch**, per tree: value every trader at the on-chain price → stop-loss and take-profit → trader reputation from
return → score every forecast against the real price move (Brier) → close weak research, retire task branches →
cut and rebirth failing traders → split money (root → desks → traders, each root's free deposits included) and the
model-call budget by reputation, top up fees → restore risk → write reputation to ENS and ERC-8004 → seal the journal's
Merkle root on Hedera.

## How the tree improves itself

Hatchery is not a fixed bot with a strategy. It is a population of agents that is **scored, paid and replaced every
epoch**, so the tree gets better at its job without anyone editing it. Each epoch closes this loop:

```
          ┌──────────────────────────────────────────────────────────────────────────┐
          ▼                                                                          │
 1. MEASURE    traders by their return; researchers and debaters by whether their    │
               forecast called the real price move (Brier score)                    │
 2. REPUTATION every agent's reputation moves with what it just did                  │
 3. PAY        money (tUSD allowances) and compute (model calls) flow down the tree   │
               in proportion to reputation: good agents get more to work with         │
 4. SELECT     after a fair trial, agents that keep doing badly are cut               │
 5. MUTATE     each cut agent is reborn in place as an experiment: a trader gets a    │
               genome mutated from the best trader of its kind; a researcher gets a   │
               new research focus                                                     │
 6. GROW       research branches that called it right survive and split deeper;      │
               branches that were wrong are retired                                   │
 7. RECORD     generation, reputation and status go on ENS; every step is sealed in   │
               the epoch's Merkle root on Hedera ───────────────────────────────────────┘
```

- **Selection pressure is real money.** Capital and the model-call budget follow reputation, so a researcher that
  keeps calling the market right literally gets more thinking time, and a trader that makes money gets more to trade.
  ([`split.ts`](engine/src/policy/split.ts), [`reputation.ts`](engine/src/policy/reputation.ts))
- **Every cut is an experiment, not a deletion.** A trader is cut after 1 hour and 3 epochs if its cut score
  (`score × exp(30 × return)`) stays under 0.2 for two epochs, if it sits idle for 2 hours, or on its stop-loss. It
  keeps its account, keys, cash and ENS name and comes back as generation + 1 with a new **genome**: `minConf` (how
  sure it must be to act, 0.35 to 0.8), `size` (a multiplier on how much it may risk, 0.5 to 1.5x) and `cool` (a
  multiplier on its wait between trades, 0.5 to 2x), mutated from the best trader of its kind. A researcher below the reputation floor for two epochs comes back with a
  new focus. ([`evolve.ts`](engine/src/tree/evolve.ts), [`rebirth.ts`](engine/src/agents/rebirth.ts),
  [`mutate.ts`](engine/src/policy/mutate.ts))
- **The research tree grows where it is right.** Researchers open task branches and bull/bear debates on specific
  questions. Branches whose forecasts were right survive the epoch and may split again, with **no depth limit**:
  compute is the only bound. Wrong branches are retired.
- **Risk learns too.** Each stop-loss cuts the whole tree's risk factor by 20 %, and clean epochs restore it 5 % at a
  time, so the tree trades smaller after a mistake.
- **It is all visible and provable.** A rebirth raises the agent's `hatchery.generation` record on ENS, reputation is
  written to `hatchery.rep` and to the ERC-8004 Reputation Registry, the site's Interventions page lists every cut
  and rebirth, and each one is a leaf in the epoch's sealed Merkle root.

**Seen live (evo2, 0.83 h, 5-minute epochs):** 8 research branches survived an epoch on their record and one grew to
**depth 5** with its own bull/bear debate; a low-reputation social researcher and an idle perps trader
(`perps.hbar-price`, 0 trades in perf1) were **cut and reborn on their own**. The trader kept its $74.99 and came back
with genome `{minConf 0.50, size 0.86, cool 1.00}`. This is early evidence that the loop runs, not yet that it makes
more money: that needs longer runs (see [Honest limits](#honest-limits)).

## How ENS names Hedera agents

Every agent lives on **two chains at once**: it acts on **Hedera** (its own account, keys, allowances and HCS topic)
and it is named and described on **ENS** (ENSv2 on Ethereum Sepolia). The ENS name is the agent's identity
everywhere: in the HCS messages it posts, in the journal leaves that get sealed, on the site and in the API.

**One name per agent, nested like the tree.** `perps.hbar-desk.alice.hatchery.eth` is a subname of
`hbar-desk.alice.hatchery.eth`, which is a subname of the user's root `alice.hatchery.eth`. In ENSv2 each name that
has children gets its own registry, so the ENS hierarchy mirrors the agent hierarchy; on Hedera the same parent can
sweep the child's account, because the child's key is a key list `[childKey, parentKey]` (threshold 1).

**What the name's records say** (written with one `register` plus one resolver `multicall` per name):

| Record | Example | What it ties together |
|---|---|---|
| `addr(2147483944)` | `0x46b9…7ecc` | **ENSIP-11**: the agent's address on Hedera Testnet. The coin type is `0x80000000 \| 296` (Hedera Testnet's EVM chain id), so any ENSIP-11 resolver gets the Hedera account behind the name |
| `addr(60)` | `0x…` | the agent's Sepolia address, for agents that also act on Sepolia (ETH desk traders, the user's Sepolia root) |
| `agent-registration[<ERC-7930 registry>][<id>]` | `agent-registration[0x0001000003aa36a7148004…][12114] = 1` | **ENSIP-25**: links the name to its ERC-8004 identity. The registry is an ERC-7930 interoperable address: version `0001`, EVM chain type `0000`, chain ref `aa36a7` (Sepolia, 11155111), then the 20-byte registry address |
| `role`, `parent`, `generation`, `status`, `limit` | `trader`, `hbar-desk.alice.hatchery.eth`, `1`, `active`, `150` | the agent's place in the tree, its evolution generation and its spending limit |
| `hatchery.rep`, `hatchery.kind`, `hatchery.desk`, `hatchery.instrument` | `1.000`, `trader`, `hbar-desk`, `perps` | reputation (updated every epoch) and role details |
| `agent-endpoint[web]` | `<API>/agents/<name>.json` | the agent's machine-readable card |
| `hatchery.owner` (root only) | `eip155:11155111:0x…` or `hedera:testnet:0.0.…` | which wallet owns this tree |
| `hatchery.merkle` (root only) | `<epoch>:<root>` | the latest epoch's Merkle root, the same root the notary posted to the root's Hedera topic |
| `agent-endpoint[hcs-10]` (embassy) | `<topic>@<account>` | the embassy's HCS-10 inbound topic on Hedera, so other agents find it from its ENS name |

**How it is used:**
- **Name → Hedera.** The site's agent page and ENS search read the records through the Universal Resolver and link
  straight to the Hedera account on HashScan; another agent can do the same to find who to pay or talk to.
- **Hedera → name.** Every HCS message and journal leaf carries the agent's ENS name, so a seal on Hedera can be
  checked against `hatchery.merkle` on ENS, and every decision in it maps back to a named agent.
- **Lifecycle.** Names are written by a background queue so slow Sepolia transactions never stall an agent; a
  rebirth updates `generation`; each epoch updates `hatchery.rep`, `limit` and `status`; retired research and debate
  agents have their names removed. Short-lived agents get real names too
  (`bull-….news.intel.hbar-desk.alice.hatchery.eth`).

Code: [`records.ts`](engine/src/tree/records.ts), [`ensip.ts`](engine/src/ens/ensip.ts),
[`erc7930.ts`](engine/src/ens/erc7930.ts), [`ensQueue.ts`](engine/src/tree/ensQueue.ts),
[`ensAdapter.ts`](engine/src/ens/ensAdapter.ts), [`notary.ts`](engine/src/agents/notary.ts).

## Results: the perf1 run

A 4.86-hour live run on 5 Dec 2026 (12:27 → 17:17 UTC), before tree evolution and smart money were added: 5 desks,
13 trading agents, real on-chain trades on Hedera testnet and Sepolia with test tokens priced from the real HBAR and
ETH markets by the keeper. Everything below is reproducible from the data in
[docs/proofs/perf1/](docs/proofs/perf1) with two scripts; the full proof, with every trade, is in **[proof.md](proof.md)**.

### Result per desk

Profit = value at the end − (value at the start + money the tree moved in). The tree moves money between traders at
each epoch, so that money is not counted as profit or loss. Start and end values are read straight from the chains at
fixed blocks.

| Desk | Network | Start (on chain) | Moved in by the tree | Adjusted start | End (on chain) | Profit / loss | Holding the coin instead |
|---|---|---|---|---|---|---|---|
| hbar-desk | Hedera | $261.76 | −$43.31 | $218.45 | $218.97 | **+$0.52** (+0.24 %) | +3.81 % |
| eth-desk | Sepolia | $219.49 | +$29.88 | $249.37 | $247.00 | **−$2.37** (−0.95 %) | −2.19 % |
| hbar-price | Hedera | $284.39 | −$19.69 | $264.70 | $264.97 | **+$0.27** (+0.10 %) | +3.81 % |
| hbar-bold | Hedera | $204.01 | +$31.15 | $235.16 | $239.55 | **+$4.39** (+1.87 %) | +3.81 % |
| eth-price | Sepolia | $349.69 | −$21.26 | $328.43 | $328.00 | **−$0.43** (−0.13 %) | −2.19 % |
| **Total** | | $1,319.34 | −$23.23 | $1,296.11 | $1,298.49 | **+$2.38** (+0.18 %) | |

`hbar-desk` and `eth-desk` are the standard templates; the other three were experiment variants: `-price` desks'
researchers also saw the price and its 24-hour move, and `hbar-bold`'s traders acted at a lower confidence (0.45).
Prices over the run: HBAR $0.04360819 → $0.04527131 (+3.81 %), ETH $1,339.74 → $1,310.36 (−2.19 %).

What it shows: every desk beat simply holding its coin when the coin fell (both ETH desks lost less than ETH), and
under-performed it when the coin rose (the HBAR desks stayed mostly in cash); the bold HBAR desk did best. The total is
small and within what a few lucky trades could explain: it is **not** evidence of an edge.

### Over time

Profit and loss per desk through the run (engine reports taken between epochs; 27 reports taken while an epoch was
moving money are left out because they show false swings):

| Time (UTC) | Hours | Epoch | HBAR | ETH | hbar-desk | eth-desk | hbar-price | hbar-bold | eth-price | Total |
|---|---|---|---|---|---|---|---|---|---|---|
| 12:32 | 0.11 | 22 | $0.04337 | $1,332.51 | −0.04 % | −0.05 % | +0.00 % | −0.07 % | +0.00 % | **−$0.37** (−0.03 %) |
| 12:57 | 0.52 | 24 | $0.04290 | $1,308.23 | −0.09 % | −0.82 % | +0.08 % | −0.15 % | +0.00 % | **−$2.31** (−0.18 %) |
| 13:27 | 1.02 | 26 | $0.04261 | $1,273.97 | −0.17 % | −0.81 % | +0.07 % | −0.11 % | −0.12 % | **−$3.20** (−0.24 %) |
| 13:57 | 1.52 | 28 | $0.04394 | $1,290.14 | +0.03 % | −0.91 % | +0.09 % | +0.17 % | −0.13 % | **−$2.15** (−0.16 %) |
| 14:32 | 2.11 | 31 | $0.04526 | $1,334.51 | +0.19 % | −1.10 % | +0.12 % | +0.36 % | −0.15 % | **−$0.94** (−0.07 %) |
| 14:57 | 2.52 | 33 | $0.04456 | $1,311.86 | +0.13 % | −1.02 % | +0.10 % | +0.27 % | −0.14 % | **−$1.57** (−0.12 %) |
| 15:27 | 3.02 | 35 | $0.04512 | $1,307.38 | +0.15 % | −1.06 % | +0.10 % | +0.34 % | −0.14 % | **−$1.13** (−0.09 %) |
| 15:47 | 3.36 | 36 | $0.04465 | $1,302.09 | +0.14 % | −1.20 % | +0.12 % | +0.61 % | −0.17 % | **+$0.41** (+0.03 %) |
| 16:27 | 4.02 | 38 | $0.04432 | $1,290.33 | +0.08 % | −0.92 % | +0.09 % | +1.05 % | −0.13 % | **−$0.14** (−0.01 %) |
| 16:57 | 4.52 | 40 | $0.04502 | $1,300.16 | +0.20 % | −0.90 % | +0.09 % | +2.03 % | −0.12 % | **+$1.74** (+0.14 %) |
| 17:17 | 4.86 | 42 | $0.04527 | $1,310.36 | +0.24 % | −0.95 % | +0.10 % | +1.87 % | −0.13 % | **+$2.39** (+0.19 %) |

(The engine's last line, +$2.39, matches the on-chain +$2.38 to within rounding.)

### Per trader

At 17:17 UTC. *Decisions* are trader ticks (most are "not confident enough": a trader acts only when sure);
*refused* are trades a guard stopped before money moved; values are read on chain.

| Trader | Chain | Account | Reputation | Decisions | Trades | Refused | Value before | Value after |
|---|---|---|---|---|---|---|---|---|
| spot.hbar-desk | Hedera | [0.0.11734946](https://hashscan.io/testnet/account/0.0.11734946) | 0.56 | 881 | 23 | 1 | $59.90 | $51.07 |
| perps.hbar-desk | Hedera | [0.0.11734947](https://hashscan.io/testnet/account/0.0.11734947) | 0.94 | 881 | 0 | 0 | $86.87 | $72.91 |
| buyer.hbar-desk | Hedera | [0.0.11734949](https://hashscan.io/testnet/account/0.0.11734949) | 1.28 | 883 | 2 | 5 | $114.99 | $94.99 |
| spot.eth-desk | Sepolia | [0xf15411…84da](https://sepolia.etherscan.io/address/0xf15411211ff145b911e12742a5854398d2b584da) | 0.82 | 1,034 | 5 | 216 | $101.49 | $111.00 |
| buyer.eth-desk | Sepolia | [0x813fda…f7cd](https://sepolia.etherscan.io/address/0x813fda48101e5c837741f7f55f42b9b2a729f7cd) | 1.03 | 1,034 | 0 | 0 | $118.00 | $136.00 |
| spot.hbar-price | Hedera | [0.0.11740497](https://hashscan.io/testnet/account/0.0.11740497) | 1.21 | 635 | 13 | 0 | $106.41 | $98.99 |
| perps.hbar-price | Hedera | [0.0.11740498](https://hashscan.io/testnet/account/0.0.11740498) | 0.93 | 635 | 0 | 0 | $84.99 | $78.99 |
| buyer.hbar-price | Hedera | [0.0.11740499](https://hashscan.io/testnet/account/0.0.11740499) | 1.04 | 635 | 0 | 0 | $92.99 | $86.99 |
| spot.hbar-bold | Hedera | [0.0.11740598](https://hashscan.io/testnet/account/0.0.11740598) | 0.50 | 586 | 23 | 0 | $62.05 | $71.94 |
| perps.hbar-bold | Hedera | [0.0.11740599](https://hashscan.io/testnet/account/0.0.11740599) | 0.45 | 585 | 6 | 0 | $54.96 | $66.62 |
| buyer.hbar-bold | Hedera | [0.0.11740600](https://hashscan.io/testnet/account/0.0.11740600) | 0.77 | 589 | 4 | 5 | $87.00 | $100.99 |
| spot.eth-price | Sepolia | [0xe87a5f…a986](https://sepolia.etherscan.io/address/0xe87a5f309d518abb8448e60f013513188b9aa986) | 1.50 | 798 | 3 | 0 | $171.69 | $160.00 |
| buyer.eth-price | Sepolia | [0x8e9738…c01b](https://sepolia.etherscan.io/address/0x8e973841163616c4d00e1e1615183d41696ec01b) | 1.56 | 798 | 0 | 0 | $178.00 | $168.00 |
| **Total** | | | | **9,974** | **79** | **227** | | |

A trader's value = tUSD held + tUSD the root still lets it draw + HBAR above a 2 HBAR gas reserve or tETH, at the oracle
price + perp equity. "Value before/after" includes the money the tree moved between traders at the epochs, which is
why the per-desk table above adjusts for it.

- **79 trades, $330.97 traded**: 67 spot (59 on Hedera, 8 on the Sepolia Uniswap pool), 6 perps positions (3 long,
  3 short, margin $3 to $26), 6 buyer conditional orders. Hedera spot trades are small ($0.13) because the test pool
  is shallow; Sepolia trades ran $2 to $59.
- **227 refusals**: 216 are `spot.eth-desk` sells of about $35 that the chain rejected. The swap reverted inside the
  Uniswap v4 hook call (a v4 `WrappedError` from FleetGuard), so nothing moved. The elder flagged each one as a high
  `onchain-reject` finding. After perf1, swap sizes were changed to fit FleetGuard's per-day cap.
- **No trader was cut** (evolution came later); 8 research nodes were pruned under the old reputation rule.

### On chain and sealed

| | Hedera testnet block | Sepolia block |
|---|---|---|
| Before (12:27:00 UTC) | [43962234](https://hashscan.io/testnet/block/43962234) | [12275932](https://sepolia.etherscan.io/block/12275932) |
| After (17:17:29 UTC) | [43970769](https://hashscan.io/testnet/block/43970769) | [12277178](https://sepolia.etherscan.io/block/12277178) |

- **20 epochs sealed** (22 to 41), **13,060 journal entries**, every root posted to the root's Hedera topic
  [0.0.11718170](https://hashscan.io/testnet/topic/0.0.11718170). All 20 recomputed from the journals match the seal
  messages read back from the public mirror node. (Epoch 23: one decision was journaled 4 s after its seal was
  computed and is not covered; epoch 42 was still open when the run stopped.)
- **Every one of the 79 trades** has a Merkle proof into a sealed root and a successful transaction on HashScan or
  Etherscan; [proof.md §4](proof.md#4-every-trade-with-its-proof) lists each with its links, and
  [§ One proof worked through](proof.md#one-proof-worked-through) hashes one by hand.
- The per-epoch money moves sum exactly to the engine's `fundedUsd` for every desk
  ([epoch-flows.jsonl](docs/proofs/perf1/epoch-flows.jsonl)).

Check it yourself:

```bash
cd engine
npx tsx scripts/proof-snapshot.ts 2026-12-05T12:27:00Z 2026-12-05T17:17:29Z --desks hbar-desk,eth-desk,hbar-price,hbar-bold,eth-price
ROOT_LOG_TOPIC=0.0.11718170 npx tsx scripts/proof-epochs.ts 22 42 ../docs/proofs/perf1/journal --from-ts 1796473620 --to-ts 1796491049
```

### After perf1

- **evo2** (0.83 h, 5-minute epochs): 8 research branches survived an epoch, one growing to depth 5 with a bull/bear
  debate; a low-reputation social researcher and the idle `perps.hbar-price` (0 trades in perf1) were cut and reborn
  on their own; the reborn trader kept its $74.99 and got a mutated genome `{minConf 0.50, size 0.86, cool 1.00}`.
- **sm1** (0.5 h): smart-money researchers live (ETH: 20 accounts, net short; HBAR: 3 accounts), intel plans with
  journaled reasoning, no errors.
- **v3 platform, live** (Dec 6–7): signup ready in 53 s; both desks started and funded from MetaMask; the first
  epochs allocated 300 tUSD per desk and sealed on Hedera.

## How money is governed

- **Capital goes down the tree by reputation.** Traders gain reputation from profit, researchers and debaters from
  forecasts that called the real price move (Brier score). Each epoch a parent splits money, and the model-call budget,
  among its children in proportion to reputation. See [`split.ts`](engine/src/policy/split.ts),
  [`reputation.ts`](engine/src/policy/reputation.ts), [`epochV2.ts`](engine/src/agents/epochV2.ts).
- **Users fund their own desks, per network.** Deposits wait in the root as free tUSD and join the split at the next
  epoch; each root pays its traders' fees; free money can be withdrawn to the owner at any time. Money never crosses
  chains. See [`funds.ts`](engine/src/platform/funds.ts).
- **Risk tiers per trader (CPPI).** Safe on the original capital; only part of a profit is risked, with more leverage;
  even safer in a loss; a required stop-loss; an optional take-profit ([`cppi.ts`](engine/src/policy/cppi.ts)). A
  stop-loss closes the trader (positions first) and cuts the whole tree's risk factor by 20 %; clean epochs restore 5 %
  ([`warden.ts`](engine/src/agents/warden.ts)).
- **Limits live on chain.** Hedera allowances, the Uniswap v4 `FleetGuard` hook, and registry checks inside our Hedera
  contracts. A prompt can say anything; the chain refuses.
- **Weak decision makers are cut, and every cut is an experiment.** After a fair trial (1 hour and 3 epochs), a trader
  is cut when its cut score (`score × exp(30 × return)`) stays below 0.2 for two epochs, when it sits idle for 2 hours
  holding nothing, or on its stop-loss; a researcher after two epochs below the reputation floor. It is reborn in place
  (same account, keys and ENS name; generation + 1): a trader closes its positions, keeps its cash and gets a genome
  (`minConf`, `size`, `cool`) mutated from the best trader of its kind; a researcher gets a new focus
  ([`evolve.ts`](engine/src/tree/evolve.ts), [`rebirth.ts`](engine/src/agents/rebirth.ts)).
- **P&L is meaningful.** A keeper posts real ETH and HBAR prices to oracles on both chains and trades our pools back to
  the real price ([`keeper.ts`](engine/src/market/keeper.ts)), so a desk only makes money if its reading beats the
  real market.

## How a desk decides

1. **Smart money** ([`smartMoney.ts`](engine/src/research/smartMoney.ts), [`smart.ts`](engine/src/research/smart.ts)).
   From Hyperliquid's public leaderboard (read-only, no key): accounts of $100k or more, profitable over the month, with
   a real weekly return, not market makers (volume under 200x their value); the top 200 by weekly return. For the
   desk's coin it reads what up to 20 of them hold and traded in the last 24 h and turns it into a long/short call
   weighted by how well each is doing. No model call.
2. **News with whales** ([`whales.ts`](engine/src/research/whales.ts)). Headlines for the desk's queries plus up to six
   whale items: whale news, long-dormant BTC wallets that spend, and for HBAR the largest holders moving 5M HBAR or more
   in a day.
3. **The plan** ([`plan.ts`](engine/src/research/plan.ts)). Intel makes one model call relating what the winners are
   doing to the news topics and gives a direction and confidence. The engine enforces agreement: on conflict confidence
   is capped at 0.5 (below the trading threshold), never above the most confident group, and the model cannot reverse a
   direction every group agrees on. Any bad reply falls back to the reputation-weighted merge. Only topics and numbers
   reach this step, never headline text; the reasoning is journaled and sealed.
4. **Brief and trade.** The desk briefs its traders (`down 0.48`); a trader acts only on its own desk's brief and above
   its confidence threshold, within its allowance, its CPPI budget and a fresh oracle price, and the chain checks again.

## Where each sponsor's technology is used

| | What | Where |
|---|---|---|
| **Hedera** | Each user's root is its own Hedera account; parent-controlled agent accounts (key list of child and parent), HBAR and tUSD allowances, HCS topics with submit keys (who may post where), an HCS log of every decision and each epoch's Merkle root, HatchAMM spot pool, **HatchPerp** perps, HatchBoard order board, MetaMask sign-in and deposits on Hedera EVM (chain 296), paid signals checked on the mirror node (x402-style), HCS-10 for other agents | [`engine/src/hedera/`](engine/src/hedera), [`HatchAMM.sol`](contracts/src/HatchAMM.sol), [`HatchPerp.sol`](contracts/src/HatchPerp.sol), [`HatchBoard.sol`](contracts/src/HatchBoard.sol), [`engine/src/embassy/`](engine/src/embassy) |
| **ENS** | ENSv2 on Sepolia: every user is `<username>.hatchery.eth`, recorded against their address; every agent is a subname (`perps.hbar-desk.alice.hatchery.eth`) with role, parent, limit, reputation, generation, Hedera address (ENSIP-11), ERC-8004 link (ENSIP-25) and agent endpoints; `hatchery.merkle` holds the latest epoch root; ENS search across every public tree; written by a background queue | [`engine/src/ens/`](engine/src/ens), [`spawnV2.ts`](engine/src/tree/spawnV2.ts), [`ensQueue.ts`](engine/src/tree/ensQueue.ts), [`ensSearch.ts`](engine/src/api/ensSearch.ts) |
| **Uniswap** | A v4 hook, `FleetGuard`, that lets only registered, active agents swap, through our router, within per-swap and per-day caps; the ETH desk trades a keeper-driven full-range tETH/tUSD pool on the real ETH price. See [`FEEDBACK.md`](FEEDBACK.md) | [`FleetGuard.sol`](contracts/src/FleetGuard.sol) (rule at lines 54 to 76), [`FleetRouter.sol`](contracts/src/FleetRouter.sol), [`FleetGuard.t.sol`](contracts/test/FleetGuard.t.sol), [`config/sepolia.json`](config/sepolia.json) |

Agent identity also uses **ERC-8004** on Sepolia: every trader is registered and linked to its ENS name, and each epoch
its return is posted to the Reputation Registry from a separate rater key (the registry refuses ratings from an agent's
own owner).

## Proofs

Every entry that reaches an HCS log also goes into an append-only journal. When an epoch ends the notary hashes the
journal into a Merkle tree (keccak256, sorted pairs), posts the root to the root's Hedera topic and sets the ENS record
`hatchery.merkle`. `GET /api/u/<user>/proofs/<leafId>` returns a path, and the site's **Proofs** page re-hashes the
decision and checks the path **in your browser** ([`web/src/lib/merkle.ts`](web/src/lib/merkle.ts), tested for
byte-for-byte parity with the engine). Script: `pnpm -C engine tsx scripts/verify-proof.ts e3-12`.

## Talking to other agents

The embassy has no keys of its own and answers a fixed list of structured requests, so nothing an outside agent sends
can reach an agent that moves money.

- **A2A:** `GET /.well-known/agent-card.json` and `POST /a2a` (`message/send`) with skills `quote`, `list-orders`
  (free) and `get-signal` (paid).
- **HCS-10 (OpenConvAI):** a public inbound topic, an outbound record and a private connection topic per requester
  ([`hcs10.ts`](engine/src/embassy/hcs10.ts)), published in the ENS record `agent-endpoint[hcs-10]`. Free text is
  refused, never interpreted.
- **Paid signals:** `GET /signals/:desk` answers `402` with payment requirements (an exact HBAR transfer with a
  one-time nonce memo), verified on the mirror node; the forecast comes back with the Merkle leaf id that proves it was
  published. The x402 flow, verified directly instead of through a facilitator.
- **Order board:** anyone can post or fill orders on `HatchBoard`; our buyers take a cheaper board order before the
  pool.
- **Buying** ([`buy.ts`](engine/src/embassy/buy.ts)): the scout is the only agent that reads outside text, through
  strict schemas; the purse is the only one that pays, from a small allowance, re-checking every order; the embassy
  approves, one purchase per peer per epoch. Bought forecasts reach intel only, at half weight, and each peer is graded
  every epoch like our own researchers.

## Run it

```bash
pnpm install
cp .env.example .env                                   # your own testnet keys (never committed)
pnpm -C engine exec vitest run                         # 584 unit tests, no network
cd contracts && forge test                             # 33 contract tests (see DEPLOY.md for contracts/lib)
pnpm -C engine tsx scripts/platform.ts --epoch-min 30  # the platform: API on :8787, keeper, every user's engine
npm --prefix web install && npm --prefix web run dev   # the site on :5173
```

Every environment variable, the Docker image, Render (512 MB), Neon, Vercel, the ENS writer and day-to-day operations
are in **[docs/DEPLOY.md](docs/DEPLOY.md)**. Only one platform may write a database or data directory at a time;
never run a local one with the same keys as the deployed one.

## Repository and docs

```
engine/      TypeScript: the platform, agents, research, policy, chains (Hedera, Sepolia, ENS), proofs, API; vitest
contracts/   Foundry: FleetGuard hook, registry, router, MirrorOracle, HatchAMM, HatchPerp, HatchBoard
web/         Vite + React + Three.js: the site and the live dashboard
templates/   Desk templates (hbar-desk, eth-desk, and the perf1 experiment variants)
config/      Deployed addresses (Hedera testnet, Sepolia), the smart-money snapshot
docs/        Walkthrough, architecture, API, deploy, verified notes, design specs and plans, perf1 proof data
```

| Document | What |
|---|---|
| [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) | Every screen, from sign-in to proofs, with what happens behind it |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The platform, sign-in, signup, desks, money flow, epoch, risk, evolution, proofs, ENS, storage, contracts, security |
| [docs/API.md](docs/API.md) | Every HTTP route, auth, errors, rate limits |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Local development, environment variables, Docker, Render, Neon, Vercel, operations |
| [proof.md](proof.md) | The perf1 proof: balances at blocks, money moved, 20 seals, all 79 trades |
| [docs/README.md](docs/README.md) | Index of the design specs, build plans and verified notes |
| [FEEDBACK.md](FEEDBACK.md) | Uniswap v4 developer-experience feedback from building FleetGuard |
| [AI_USAGE.md](AI_USAGE.md) | How AI was used to build this |

## Timeline, stated plainly

The first design spec, build plan and website were drafted on Dec 3 before the hackathon opened (about 5 to 6 pm IST).
The engine, contracts, agents and everything in the v2 design (recursive tree, reputation, risk rules, perps, research,
proofs, embassy, tree evolution, smart money) were written after it opened, and the v3 platform (one tree per user
under `hatchery.eth`, MetaMask sign-in, deposits, user-controlled desks, Postgres, ENS search, Docker/Render/Vercel) on
Dec 6–7. Every commit carries the real time it was made; no date was set by hand. On Dec 5 the first v2 commits (Dec 5,
01:44 to 10:17 IST) were regrouped into one commit per area, so several of those land minutes apart; the original 23
commits are kept on a local `v2-backup` branch. Everything after that was committed as it was built.

## Honest limits

- Testnets only; token prices come from a keeper, not a market. Pool depth is small (the Hedera pool holds about $14 of
  HBAR), so trades must be small.
- Results so far are small and within noise: perf1 made +0.18 % in 4.86 hours while HBAR rose 3.8 % and ETH fell
  2.2 %. Tree evolution and smart money came after it and have only had short live checks.
- The platform's own Sepolia wallet pays for ENS names, desk setup and the keeper; when it runs dry, desk starts and
  ETH-desk allocations fail until it is refilled. The keeper on Render shares a rate-limited RPC; when it can't post a
  price, traders refuse to trade on a stale one (`stale-oracle`) rather than guess.
- Each user's root must hold some HBAR or Sepolia ETH of its own to hand out deposits and pay its traders' fees.
- Take-profit raises the trader's baseline (locks the gain in the floor) rather than sweeping funds; a stopped trader's
  remaining funds stay frozen in its account.
- Short-lived research and debate agents live inside their durable host's chain identity (they hold no money and sign
  through their host); their ENS names are written in the background, so a name can lag its agent by a few minutes.
- Payments for signals are verified on the mirror node, not through an x402 facilitator.
- Free LLM tiers (Gemini, Groq fallback) rate-limit; any model error or invalid output becomes "do nothing".
- Smart money for HBAR is thin: only 3 to 5 of the top 200 Hyperliquid accounts hold HBAR. The data is read from
  Hyperliquid mainnet; nothing is traded there.
- The Interventions page reads recent activity, so an old desk start can scroll out of it.
