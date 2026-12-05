# HANDOFF: Hatchery (ETHGlobal Agentic Markets)

Written 2026-12-05 about 11:20 IST. Deadline: **Sun 2026-12-06 10:30 pm IST**.

## Goal and hard constraints
- Win Agentic Markets using only **Hedera + ENS + Uniswap**, at **$0 real spend** (Hedera testnet + Ethereum Sepolia only).
- Project: **Hatchery**, a governed, money-earning tree of AI agents (root > desks > intel/researchers/debaters, spot/perps/buyer traders, warden, notary, embassy).
- Do NOT fake commit timestamps (refused repeatedly; README states the timeline plainly). Do NOT push to GitHub unless asked (branch `v2` is local only; `main` on origin has the 7 v1 commits). No mainnet/real money. Polymarket is parked (idea: a paper-trading child of the root; user said "later").
- Never commit or print `.env`, `data/`, keys. Only one engine process may write `data/` (lock in `data/engine.lock`).
- Careful: `pkill -f <pattern>` kills your own shell. Find pids with `ps -eo pid,args | grep "[r]un-live"` and `kill <pid>`.

## Repo state
- Branch `v2`, working tree clean at last check. Latest commits: `ddec58c` notary ENS-failure fix, `b031d75` experiment variants + LLM limiter + ab1 design doc, `3166cda` realistic sizing + live orchestrator. `v2-backup` = old 23-commit history.
- 274 engine tests pass (`cd engine && pnpm vitest run`); 33 Foundry tests; `npx tsc --noEmit` clean.
- Design docs: `docs/superpowers/specs/2026-12-05-hatchery-v2-design.md`, plan next to it, `docs/experiments/ab1-design.md` (pre-registration of the A/B run).

## What was just done
1. Added experiment switches: `intel.priceContext` (researchers see price and 24 h move) and `trading.minConfidence` (default 0.55, range 0.4-0.9) in `engine/src/stack/desk.ts`; used in `research/researcher.ts`, `traders/common.ts` (`ready`), `market/prices.ts` (`marketContext`, 5 min cache).
2. LLM limiter in `createLlm` (minGapMs, maxConcurrent); `scripts/run-live.ts` uses 1500 ms / 3 concurrent.
3. Four templates: `templates/{hbar-price,hbar-bold,eth-price,eth-bold}.yaml`.
4. Notary: failed ENS write no longer loses the seal.

## run1 (finished/stopped) result
Started 10:34, stopped about 11:17 (about 0.7 h). Epoch 4 ended and epoch 5 began, reputations updated (hbar traders about 1.011), risk factor 1.0, no stop-outs. hbar-desk +$0.34 (+0.11%) vs HBAR -0.36%; eth-desk -$1.00 (-0.33%) vs ETH -0.1%, zero eth actions. The EPOCH line never printed because the seal's ENS write failed on a flaky Sepolia RPC (now fixed). Epoch 4 journal exists (`data/journal/epoch-4.jsonl`, 165 entries) but has **no seal file**; the notary will seal it idempotently if called for epoch 4. Pipeline works; too short and too quiet to say anything about earning.

## In progress right now
- `scripts/spawn-desks.ts hbar-price hbar-bold eth-price eth-bold` was started in the background, log at `/tmp/claude-1000/-home-kxizen-work-hatchery/50dc8cf6-b434-465b-9b98-a4e888dba2f2/scratchpad/spawn4.log` (it last said "permanent children ready"; Sepolia ENS steps are slow, expect many minutes). Check it finished ("spawned ..." x4) before starting the run.

## Next steps (the user said yes to the 6-desk A/B run)
1. Confirm all 4 desks spawned and the spawn process exited (lock released).
2. Start the run detached, with the scratchpad log:
   `cd engine && sh scripts/run-bg.sh <log> 22000 pnpm tsx scripts/run-live.ts --hours 6 --label ab1`
   Watch REPORT/EPOCH/FINAL lines; results append to `data/experiments/ab1.jsonl`.
3. Report roughly hourly, honestly: all six desks, P&L vs hold-asset, noise caveat. No code or parameter changes during the run (per `ab1-design.md`).
4. Hedera pool is only about $14 deep, so Hedera spot trades are capped near $0.13; Hedera P&L comes mostly from perps and the vault. Sepolia pool is about $300k deep.
5. Expected end: about 6 hours after start (about 18:00-18:30 IST).

## Remaining list (after the run starts)
- Deploy HatchBoard on Sepolia and an outside-agent board demo (scripts not written: `DeployBoard.s.sol`, `board-demo`).
- Live epoch + seal + proof verification (`scripts/verify-proof.ts e<epoch>-<n>`); embassy payment demo (`peer-server.ts` + `embassy-setup.ts`).
- Restart API (`scripts/serve.ts`, ACTIONS=off for read-only) and web (`npm --prefix web run dev`), browser-check Tree/Risk/Proofs; prune old v1 teams from the dashboard.
- Submission pack: host site/API publicly, update ENS endpoint records from localhost, demo script/video, user submits the Uniswap feedback form (`FEEDBACK.md`), push v2 only when the user asks.
- Optional, user has not chosen: make Hedera feel more central (weight A/B toward Hedera desks, cut Sepolia traffic, Hedera-first dashboard).
- Parked: Polymarket paper desk.

## Key facts
- Chains: Hedera testnet (operator about 491 HBAR), Sepolia (wallet 0x77Be..., about 0.146 ETH, has an EIP-7702 delegation: one in-flight tx at a time; forge needs `--gas-estimate-multiplier 1500 --slow`).
- Config of deployed contracts: `config/hedera.json`, `config/sepolia.json`.
- LLMs: Gemini `gemini-3.5-flash-lite` primary, Groq `openai/gpt-oss-120b` fallback (keys in `.env`).
- Runtime paths: data in `/home/kxizen/work/hatchery/data/`; scratchpad logs in `/tmp/claude-1000/-home-kxizen-work-hatchery/50dc8cf6-b434-465b-9b98-a4e888dba2f2/scratchpad/`.
- Full earlier transcript: `/home/kxizen/.claude/projects/-home-kxizen-work-hatchery/50dc8cf6-b434-465b-9b98-a4e888dba2f2.jsonl`.
