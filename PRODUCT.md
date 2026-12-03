# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
Vite + React + TypeScript + React Router + Three.js (user choice, confirmed). The same repo will later hold the engine (Node/TS), contracts (Foundry) and the live dashboard.

## Users
Crypto builders and DeFi-literate operators who want AI agents to handle on-chain work but will not hand an agent an unlimited wallet. Secondary audience: ETHGlobal Agentic Markets judges (Hedera, ENS, Uniswap partners) evaluating the project from the site and a 2–4 minute video. [Inferred from the project brief; not interviewed.]

## Product Purpose
Hatchery is a platform for governed agent teams. A human owns the top of an ENS subtree; a root agent spawns teams beneath it, grants each trader a spending allowance, watches the teams through an "elder" agent, and prunes or reproduces teams each epoch. Users pick a template job, build their own stack from building blocks, or drive the engine through an API.

## Positioning
Agent teams whose org chart is enforced by the chains, not by prompts: ENS names the agents, Hedera enforces budgets and who may talk to whom, and a Uniswap v4 hook enforces on-chain trading limits. Utility agents that read the web hold no money; trading agents that hold money never read raw web content.

## Operating Context
- Engine runs on a server; money, allowances, messaging and audit logs live on Hedera testnet; names, identity and config live in ENSv2 on Sepolia; the FleetGuard hook, registry and router live on Uniswap v4 on Sepolia.
- No funds move between Hedera and Sepolia; the same engine and ENS tree govern both.
- Everything runs on testnets and free tiers. No mainnet and no real money.

## Capabilities and Constraints
- Tree roles: root, elder, team lead, utility agent, trader.
- Governance rules: parents control children; children never control parents; siblings may watch but only report to their parent; the elder watches all teams, holds no money and reports to the root; cousins may chat, and chat never triggers a trade.
- Templates: Loan Guardian, News Desk, ETH Desk. Users may also assemble a stack (utility block, trader block, venue, spending limit, strategy prompt, score).
- Users may choose any data source for utility agents but may not supply trading code; trading actions come only from built-in blocks.
- Interfaces: dashboard, REST API, MCP server (stretch).
- Open decisions: final product name is assumed to be "Hatchery" (not confirmed by the user); no pricing exists and none may be invented.

## Brand Commitments
Working name "Hatchery". Spawning, teams, an elder, pruning and reproduction are the product's own vocabulary. The user wants a modern AI-product feel with a cursor-interactive animated 3D geometric background on the landing page.

## Evidence on Hand
No customers, testimonials, benchmarks, pricing or live deployments exist. Any demo data on the site must be labelled synthetic. Contract addresses, endpoints and ENS names do not exist yet and must appear only as clearly marked placeholders.

## Product Principles
1. Authority is visible: every limit and rule on screen names the chain that enforces it.
2. The agent that reads the internet never holds money.
3. Every action leaves a public, timestamped trail.
4. Humans stay at the top of the tree.
5. Show the mechanism working before explaining it.

## Accessibility & Inclusion
No product-specific requirement established. Standard web accessibility expected: contrast, keyboard focus, reduced-motion respect for the animated background.
