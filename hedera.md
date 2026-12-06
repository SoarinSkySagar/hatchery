# Hedera track

## Requirements

| Requirement | Where |
|---|---|
| **Public GitHub repo with a README covering setup, architecture and how the agent makes its decisions** | Setup: [Run it](README.md#run-it) and [docs/DEPLOY.md](docs/DEPLOY.md). Architecture: [How it works](README.md#how-it-works) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Decisions: [How a desk decides](README.md#how-a-desk-decides), [How the tree improves itself](README.md#how-the-tree-improves-itself) and the walkthrough in [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) |
| **Demo video (5 minutes or less) showing the agent making a decision and acting on it** | The demo shows the decision chain as it happens (research → intel plan → brief → each trader's decision, each an HCS message) and a trade the agents made, traced from its HCS message to its Hedera transaction and Merkle proof. Why one decision can't be filmed becoming a trade within 5 minutes is explained just below |

## Why the video can't show one decision becoming a trade in real time

The agents are built to trade rarely, and only when they are sure. A trader acts on a brief only above its confidence
threshold; most of the time it correctly logs *not confident enough* and holds. Money reaches the traders only at an
epoch (every 30 minutes), and what the tree learns shows up only across epochs. In the perf1 run, 13 traders made
**9,974 decisions in 4.86 hours and 79 of them were trades (0.8 %)**, about one trade per trader every 48 minutes.
Forcing a trade for the camera would mean turning off the guardrails that are the point of the project.

So the demo shows every step of a decision live (the researchers' reports, intel's plan, the desk's brief and each
trader's decision, all appearing as HCS messages) and then replays a real trade from the record. Every one of the 79
perf1 trades is in [proof.md §4](proof.md#4-every-trade-with-its-proof) with its HashScan transaction and a Merkle proof
into a root sealed on Hedera.

## Extra points we implemented

| Extra | What we built | Verify |
|---|---|---|
| **Reacts to live data: oracle prices, news, onchain events** | A keeper posts the real HBAR and ETH prices to on-chain oracles every 3 minutes, and traders refuse to act on a price older than 15 minutes. Researchers read live news, Hyperliquid smart-money positions, and Hedera **mainnet** whale transfers (holders moving 5M+ HBAR in a day, read from the mirror node) | [`keeper.ts` L71](engine/src/market/keeper.ts#L71), [`venues.ts` L104](engine/src/evm/venues.ts#L104) (staleness), [`traders/common.ts` L71–L72](engine/src/traders/common.ts#L71-L72) (refusal), [`whales.ts` L17](engine/src/research/whales.ts#L17), [`sources.ts` L23](engine/src/research/sources.ts#L23), [`smartMoney.ts`](engine/src/research/smartMoney.ts) |
| **Guardrails: spending limits, human approval for large moves** | On chain: each agent has its own Hedera account; traders spend only through **HBAR/tUSD allowances** from their parent; our Hedera contracts check a registry for per-swap and per-day caps and per-agent maximum leverage. In the engine: CPPI risk budgets, a required stop-loss, and a tree-wide risk factor that shrinks after every loss. The model's output is clamped (on conflicting signals confidence is capped at 0.5, below the trading threshold). Humans: only the owner starts, pauses and resumes desks and withdraws; there is no per-trade approval, the caps make that unnecessary | [`allowances.ts` L5, L19](engine/src/hedera/allowances.ts#L5), [`HatchAMM.sol` L57–L62](contracts/src/HatchAMM.sol#L57-L62), [`HatchPerp.sol` L62–L66](contracts/src/HatchPerp.sol#L62-L66), [`cppi.ts`](engine/src/policy/cppi.ts), [`warden.ts`](engine/src/agents/warden.ts), [`plan.ts` L8](engine/src/research/plan.ts#L8) |
| **Useful decision audit trail on HCS** | Every agent has its own HCS topic, and **every decision, refusal, trade, report, brief and reallocation is a message on it**, signed by that agent's key (the topic's submit key). The same entries form each epoch's Merkle tree; the notary posts the root to the root agent's topic, so any single decision can be proven against Hedera. The site's Activity page and Proofs page read this trail, and the Proofs page verifies a decision in your browser | [`tree/live.ts` L28–L39](engine/src/tree/live.ts#L28-L39) (post to HCS + journal), [`topics.ts` L4–L22](engine/src/hedera/topics.ts#L4-L22) (submit keys), [`notary.ts` L21](engine/src/agents/notary.ts#L21) (seal on HCS), perf1 seals on topic [0.0.11718170](https://hashscan.io/testnet/topic/0.0.11718170) |
| **Multiple agents coordinating or competing** | Each user's tree has about 20 or more agents: researchers that share findings, **bull and bear debaters that argue a call** with the researcher judging, intel combining their reports into a plan, a desk briefing its traders, an elder watching everyone and a warden managing risk. They **compete for capital and compute**: each epoch money and model calls flow by reputation, and losers are cut and reborn as mutated experiments | [`debate.ts`](engine/src/research/debate.ts), [`plan.ts`](engine/src/research/plan.ts), [`epochV2.ts`](engine/src/agents/epochV2.ts), [`evolve.ts`](engine/src/tree/evolve.ts), [`elder.ts`](engine/src/agents/elder.ts) |
| **Pays for its own data via x402** | The embassy buys forecasts from other agents through an x402-style flow: a peer answers `402` with payment terms, the **purse** pays in HBAR from its own small allowance (allowlisted payee, price cap), and the forecast is graded like our own researchers. We also **sell**: `GET /signals/:desk` answers `402`, and the payment is verified on the Hedera mirror node. Payments are verified directly rather than through an x402 facilitator | [`buy.ts` L66–L72, L158](engine/src/embassy/buy.ts#L66-L72) (approve and pay), [`allowances.ts` L46](engine/src/hedera/allowances.ts#L46), [`embassy.ts` L68–L90](engine/src/embassy/embassy.ts#L68-L90) (402 terms, mirror-node check) |
| **On-chain agent identity (ERC-8004 or HCS-14)** | **ERC-8004**: every trader is registered in the ERC-8004 Identity Registry (on Sepolia) and linked from its ENS name (ENSIP-25); its Hedera account is in the same ENS name (ENSIP-11), so one identity covers both chains. Each epoch its return is posted to the ERC-8004 Reputation Registry. The embassy is also reachable over **HCS-10** (OpenConvAI) | [`erc8004.ts` L25](engine/src/identity/erc8004.ts#L25), [`spawnV2.ts` L179–L182](engine/src/tree/spawnV2.ts#L179-L182), [`reputation.ts`](engine/src/identity/reputation.ts), [`hcs10.ts`](engine/src/embassy/hcs10.ts), [How ENS names Hedera agents](README.md#how-ens-names-hedera-agents) |

Also on Hedera: every user's root and every agent is its own Hedera account with a key list `[childKey, parentKey]`
so a parent can always sweep a child ([`accounts.ts` L14–L16](engine/src/hedera/accounts.ts#L14-L16)), and the HBAR
desk trades on our Hedera EVM contracts: HatchAMM spot, HatchPerp perps and the HatchBoard order board
([`config/hedera.json`](config/hedera.json)).
