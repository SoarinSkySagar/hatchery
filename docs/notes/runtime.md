# Agent runtime (Task 8): verified live

- Unit tests: `pnpm -C engine vitest run test/agents.test.ts` (16 tests, fake chains and fake LLM).
- Live: `pnpm -C engine tsx scripts/demo-run.ts demo` spawns team `demo` (http-json CoinGecko HBAR price -> allowance-draw trader) and runs one cycle.
  - utility reported HBAR price; lead briefed; real Gemini (gemini-3.5-flash-lite) decided `draw 2`; the trader drew 2 HBAR through the Hedera allowance (20 -> 18 remaining).
  - A report with an extra `note` field (prompt-injection attempt) was dropped by the lead as `report-rejected`; the trader never saw it.
- Flow: utility -> `<lead>/reports` -> lead validates (Report schema) -> `<lead>/commands` brief -> trader. Trader reads only its parent's commands.
- Guardrail before money moves: known action, amount <= min(maxTrade, remaining allowance); Hedera enforces the cap again. Failed draws are logged `refused`.
- LLM: Gemini primary (2 tries), Groq gpt-oss-120b fallback; any error or invalid JSON becomes `none`.
- Jobs are plugins (`src/blocks/registry.ts`): built-ins are noop, `http-json` (keyless HTTPS number reader) and `allowance-draw` (demo trader). Real jobs register their own blocks.
- Leaves behind: team `demo` is live (limit 20). Prune with a one-liner via pruneTeam('demo').
