# AI usage

This project was built with Claude Code (Claude Sonnet 5.5) working with the author, who made the product decisions (concept, the governance rules, the three partner tracks, no real spend, which parts to build and when).

Claude wrote or drafted: the design spec and build plan, the website (design direction via the Impeccable skill), the engine (ENS, Hedera, ERC-8004, spawn/prune, agent runtime, epochs, elder, API), the Solidity contracts and their tests, and the live demo scripts. Everything was run against real testnets and unit tests before being kept; failures found that way (for example a paused team's budget being counted twice, Sepolia gas estimates, delegated-account transaction limits) are recorded in `docs/notes/`.

At runtime the agents call an LLM (Gemini, with Groq as fallback). Any invalid model output becomes "do nothing"; spending limits are enforced on-chain, not by the model.
