# ab1: six desks, six hours (written before the run starts)

Question: do the desks make money on testnet, and do two small changes help?

| desk | chain | change vs. baseline |
|---|---|---|
| hbar-desk | Hedera | baseline |
| hbar-price | Hedera | researchers also see the price and the 24 h move (`intel.priceContext`) |
| hbar-bold | Hedera | traders act at confidence >= 0.45 instead of 0.55 (`trading.minConfidence`) |
| eth-desk | Sepolia | baseline |
| eth-price | Sepolia | as hbar-price |
| eth-bold | Sepolia | as hbar-bold |

Setup: 300 tUSD per desk, same risk rules, same sources and queries, one process (`scripts/run-live.ts --hours 6 --label ab1`), epoch every 30 min, report every 10 min, LLM calls shared and rate-limited.

Metric: desk P&L in USD and % from trader values at start to end, next to the asset's own move (hold) and cash (0 %).

Rules: no code or parameter changes during the run. If something breaks, it is reported, not hidden.

Honest limits: one 6 h window, one market regime, LLM output is noisy, the Hedera pool is tiny (about $14, trades capped near $0.13) so Hedera spot barely moves the result. A difference of a few cents between desks is noise; I will not claim a variant "works" from one run.
