# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
Vite + React + TypeScript + React Router + Three.js (user choice, confirmed). The same repo will later hold the engine (Node/TS), contracts (Foundry) and the live dashboard.

## Users
Crypto builders and DeFi-literate operators who want AI agents to handle on-chain work but will not hand an agent an unlimited wallet. Secondary audience: ETHGlobal Agentic Markets judges (Hedera, ENS, Uniswap partners) evaluating the project from the site and a 2–4 minute video. [Inferred from the project brief; not interviewed.]

## Product Purpose
Hatchery is a platform for governed, self-improving agent trees (v3). A person signs in with MetaMask, picks a username and gets their own tree at `<username>.hatchery.eth` (`hatchery.eth` is only the platform's name, not an agent). Their root agent has its own Hedera account and permanent agents (elder, warden, notary, embassy). The owner starts and pauses desks (the HBAR desk on Hedera, the ETH desk on Uniswap v4 on Sepolia), funds them with test tUSD and gas on each desk's network, and watches the tree research, trade, get paid by reputation, cut and rebirth its weak members, and seal every decision into a Merkle root.

## Positioning
Agent teams whose org chart is enforced by the chains, not by prompts: ENS names the agents, Hedera enforces budgets and who may talk to whom, and a Uniswap v4 hook enforces on-chain trading limits. Utility agents that read the web hold no money; trading agents that hold money never read raw web content.

## Operating Context
- Engine runs on a server; money, allowances, messaging and audit logs live on Hedera testnet; names, identity and config live in ENSv2 on Sepolia; the FleetGuard hook, registry and router live on Uniswap v4 on Sepolia.
- No funds move between Hedera and Sepolia; the same engine and ENS tree govern both.
- Everything runs on testnets and free tiers. No mainnet and no real money.

## Capabilities and Constraints
- Tree roles: root (one per user), elder, warden, notary, embassy (gate, scout, purse), desk, intel, researchers (smart, news, social, task branches, bull/bear debaters), traders (spot, perps, buyer).
- Governance rules: parents control children; children never control parents; siblings share findings but report to their parent; cousins talk only on a public channel that never triggers a trade; readers never hold money and holders never read raw text.
- Desks: `hbar-desk` and `eth-desk`, started, paused and resumed only by the owner; nothing starts by itself.
- Money: users fund their own desks per network (deposit model); the platform gives no capital; withdrawals go back to the signed-in address.
- Sign-in: MetaMask only (Ethereum Sepolia, or Hedera Testnet chain 296). No demo mode: signed-out visitors see no dashboard.
- Interfaces: the site and dashboard, a REST API, A2A and HCS-10 for other agents.
- Testnets and free tiers only. No mainnet and no real money; no pricing exists and none may be invented.

## Brand Commitments
Working name "Hatchery". Spawning, teams, an elder, pruning and reproduction are the product's own vocabulary. The user wants a modern AI-product feel with a cursor-interactive animated 3D geometric background on the landing page.

## Evidence on Hand
- Live deployment: site on Vercel, API on Render, state in Neon; real users' trees run on Hedera testnet and Sepolia.
- perf1 (4.86 h, five desks): +$2.38 on $1,296.11 (+0.18 %), 79 on-chain trades, 20 of 20 Merkle seals verified; small and within noise, never to be presented as an edge.
- Contract addresses and ENS names are real (config/hedera.json, config/sepolia.json, `*.hatchery.eth` on Sepolia).
- No customers, testimonials or pricing exist.

## Product Principles
1. Authority is visible: every limit and rule on screen names the chain that enforces it.
2. The agent that reads the internet never holds money.
3. Every action leaves a public, timestamped trail.
4. Humans stay at the top of the tree.
5. Show the mechanism working before explaining it.

## Accessibility & Inclusion
No product-specific requirement established. Standard web accessibility expected: contrast, keyboard focus, reduced-motion respect for the animated background.
