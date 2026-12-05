# HANDOFF: Hatchery (ETHGlobal Agentic Markets)

Updated 2026-12-06 about 03:30 IST. Deadline: **Sun 2026-12-06 10:30 pm IST**.

## Goal and hard constraints
- Win Agentic Markets using only **Hedera + ENS + Uniswap**, at **$0 real spend** (Hedera testnet + Ethereum Sepolia only).
- Project: **Hatchery**, a governed, self-improving, money-earning tree of AI agents (root > desks > intel with smart, news and social researchers > branches and debaters; spot/perps/buyer traders; warden, notary, embassy).
- Never fake or hand-set commit timestamps. Push when the user asks. No mainnet or real money (Hyperliquid and the Hedera mainnet mirror are read only).
- Never commit or print `.env`, `data/`, keys. Only one engine process may write `data/` (lock in `data/engine.lock`).
- Careful: `pkill -f <pattern>` kills your own shell. Find pids with `ps -eo pid,args | grep "[r]un-live"` and `kill <pid>` (one pid per call in zsh).

## Repo state
- `main` and `v2` both at the latest commit on origin (v2 fast-forwarded into main on 2026-12-06). `v2-backup` (local only) keeps the original 23 early v2 commits.
- 369 engine tests pass (`cd engine && npx vitest run`); `npx tsc --noEmit -p engine` clean; 33 Foundry tests.
- Specs and plans in `docs/superpowers/`: v2 design, tree evolution (`2026-12-05-tree-evolution-design.md`, plan `2026-12-06-tree-evolution.md`), smart money (`2026-12-06-smart-money-design.md`, plan next to it).

## What exists now (beyond the v2 design)
- **Tree evolution**: probation (1 h and 3 epochs), trader cut score `exp(30 x return)`, idle cut (2 h, nothing held), stop-loss rebirth (rep 0.5), researcher rebirth with a new focus, surviving research branches with no depth limit, compute flowing down branches by reputation. Notes: `docs/notes/evolution.md`.
- **Smart money**: a `smart` researcher per desk (Hyperliquid winners in the desk's coin), whale items in the news researcher, intel planning call relating smart money to news (social out of the decision). Notes: `docs/notes/smart-money.md`. All five live desks have their smart researcher (added with `scripts/add-researcher.ts smart ...`).
- **Proof of perf1**: `proof.md` with data in `docs/proofs/perf1/`; reproduce with `scripts/proof-snapshot.ts` and `scripts/proof-epochs.ts`.
- **Faster epochs**: registry caps rewritten only outside a headroom band, Hedera and Sepolia trader steps side by side (money split 43-83 s instead of about 207 s). Swap sizes fit the FleetGuard daily cap.

## Results so far
- perf1 (4.86 h, before evolution and smart money): +$2.38 on $1,296.11 (+0.18 %); HBAR +3.8 %, ETH -2.2 %. 8 researchers were pruned under the old rule; no trader was ever cut.
- evo2 (0.83 h): 8 research branches survived an epoch (one grew to depth 5); a low-rep researcher and an idle perps trader (`perps.hbar-price`, 0 trades in perf1) were cut and reborn on their own.
- sm1 (0.5 h): smart researchers posting (ETH: 20 accounts, net short; HBAR: 3 accounts), intel plans with journaled reasoning, no tick errors.

## Next steps
1. Start a long performance run with everything on: `cd engine && sh scripts/run-bg.sh <log> 21600 npx tsx scripts/run-live.ts --hours 5 --epoch-min 10 --report-min 10 --label perf2`. Use the last REPORT taken between epochs for results (REPORT-SKIP marks the ones that would have been mid-epoch).
2. Write `docs/proofs/perf2` and a proof section with the two proof scripts.
3. Browser-check the dashboard (API `scripts/serve.ts` with ACTIONS=off on :8787, web on :5173): cut/reborn/survived entries, smart researchers, plan reasoning.
4. Submission pack: host site/API, ENS endpoint records off localhost, demo video, the user submits `FEEDBACK.md` to Uniswap.

## Known open items
- SIGTERM to the run-live process once ended a run mid-epoch without its FINAL report (cause not found; an isolated tsx test handled the signal fine).
- Deferred minors: forecasts over 1 KB (very deep branches) are split by HCS and dropped; a reborn spot trader forces one extra caps write; a failed intel post is not retried until new forecasts arrive; `addResearcher` is not idempotent after a partial failure.

## Key facts
- Chains: Hedera testnet operator; Sepolia wallet 0x77Be... has an EIP-7702 delegation (one in-flight tx at a time). Historical Sepolia reads need an archive node: the proof script uses Tenderly's public gateway.
- Config of deployed contracts: `config/hedera.json`, `config/sepolia.json`.
- LLMs: Gemini primary, Groq fallback (keys in `.env`).
- Data in `/home/kxizen/work/hatchery/data/` (tree, keys, journal, experiments); backups `data/tree.json.bak-before-*`.
