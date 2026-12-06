# HANDOFF: Hatchery (ETHGlobal Agentic Markets)

Updated 2026-12-07 about 01:00 IST.

## Goal and hard constraints
- Agentic Markets with only **Hedera + ENS + Uniswap**, at **$0 real spend** (Hedera testnet + Ethereum Sepolia only).
- Hatchery v3: every user signs in with MetaMask and gets their own governed, self-improving agent tree at
  `<username>.hatchery.eth` (`hatchery.eth` is only the platform's name). Users start the HBAR desk and/or the ETH desk,
  fund them on each desk's own network, and watch, pause, resume and withdraw.
- Never fake or hand-set commit timestamps. Push when the user asks. No mainnet or real money (Hyperliquid and the
  Hedera mainnet mirror are read only).
- Never commit or print `.env`, `data/`, keys. One writer per data directory or database (lock file / advisory locks).
  Never run a local platform with the same keys while Render runs, unless the user says so.
- `pkill -f <pattern>` kills your own shell. Find pids with `ps -eo pid,args | grep "[p]latform"` and `kill <pid>`.
- The platform's Sepolia wallet 0x77Be…F79c (`SEPOLIA_ROOT_KEY`, EIP-7702 delegated, one tx in flight) must never be
  used as a MetaMask user account.

## Deployment
- Site: <https://hatchery-iota.vercel.app> (Vercel project `hatchery`, Hobby; `VITE_API_URL` = the Render URL).
  Deploy: `cd web && npx vercel@latest deploy --prod --yes`.
- API: <https://hatchery-platform-v3.onrender.com> (Render Starter, image-backed). Image
  `soarinskysagar/hatchery-platform` (tags `latest`, `v3`, `<sha>`), built from a clean `git archive v3`. Redeploy:
  push the image, then Render "Deploy latest reference" (manual).
- State: Neon Postgres (`DATABASE_URL`, `KEY_ENCRYPTION_SECRET`). A redeploy waits for the old instance's locks.
- Full guide: [docs/DEPLOY.md](docs/DEPLOY.md).

## Repo state
- `v3` is the working branch; `main` is kept equal to it (`git push origin v3:main`, then `git fetch . v3:main`).
- 584 engine tests pass (`cd engine && npx vitest run`), 33 Foundry tests.
- Docs: README (with the perf1 data), docs/WALKTHROUGH.md (live screenshots), ARCHITECTURE.md, API.md, DEPLOY.md,
  docs/README.md (index of specs, plans, notes).

## Live state (7 Dec)
- Users `deskpilot` (test wallet) and `abc` (the author's) are live with both desks active. deskpilot: 300 tUSD
  allocated on each desk.
- `abc`'s ETH desk: 100 tUSD stays free because its Sepolia root holds 0 ETH (the epoch can't send `approve` or top up
  gas). The site now says so on the desk card; the fix is to deposit about 0.005 Sepolia ETH to the root.
- Platform wallet refilled (0.297 Sepolia ETH on 7 Dec).
- Fixed 7 Dec: from 18:50 to 19:07 UTC every trader refused with `stale-oracle`. The keeper posted Sepolia first, and a
  stuck Sepolia send blocked the Hedera prices too. Each chain is now its own lane (`src/market/keeper.ts`); needs the
  new image deployed on Render.

- Fixed 7 Dec: ERC-8004 reputation feedback failed for every trader. The rater wallet was topped up only at start (0.001
  ETH) and ran dry within an epoch or two; it is now topped up before ratings while running (`keepFunded`).

## Open items
1. On Render, change the Docker Command's `--keeper-min 15` to 5 (15 left every price stale; the new image caps it at 7
   anyway) and set `SEPOLIA_MIN_PRIORITY_GWEI=0.1`. Consider caching Sepolia balances to cut Infura 429s.
2. Set `SEPOLIA_MIN_PRIORITY_GWEI=0.1` on Render (default 1.5 overpays).
3. Optional: run `scripts/ens-writer-setup.ts` (dry run first, no platform running) and set `ENS_WRITER_KEY`.
4. Live E2E not yet run: desk pause/resume and withdraw on Render.
5. Interventions reads recent activity only; old desk starts scroll out.
6. Rotate the Infura key and the testnet account key that were shared during development.
7. Deferred minors: forecasts over 1 KB are split by HCS and dropped; a reborn spot trader forces one extra caps
   write; a failed intel post is not retried until new forecasts arrive; `addResearcher` is not idempotent after a
   partial failure.

## Results
- perf1 (4.86 h, before evolution and smart money): +$2.38 on $1,296.11 (+0.18 %); HBAR +3.8 %, ETH −2.2 %. Proof in
  `proof.md`, data in `docs/proofs/perf1/`.
- evo2 (0.83 h): research branches survived and grew to depth 5; a weak researcher and an idle trader cut and reborn.
- sm1 (0.5 h): smart-money researchers and intel plans live.
- v3 live: signup ready in 53 s; both desks started, funded and allocated for deskpilot.

## Key facts
- Deployed contracts: `config/hedera.json`, `config/sepolia.json`. Historical Sepolia reads need an archive node (the
  proof script uses Tenderly's public gateway).
- LLMs: Gemini primary, Groq fallback.
- Local data in `data/` (tree, keys, journal, experiments; backups `data/tree.json.bak-before-*`); the platform's state
  is in Neon.
