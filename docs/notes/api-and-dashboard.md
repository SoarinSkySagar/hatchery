# Read-only API and dashboard wiring

- Run: `pnpm -C engine tsx scripts/serve.ts` (port from API_URL, default 8787) and `npm --prefix web run dev` (5173). Web reads `VITE_API_URL` (default http://localhost:8787).
- API (`engine/src/api/`): `GET /api/snapshot` (teams, agents, activity, budget), `GET /tree` (no keys), `GET /agents/:name.json` (ERC-8004 registration card, the URL each trader registered), `GET /agents/:name/log`, `GET /health`. Read-only, CORS open, snapshot cached and refreshed in the background (the Hedera mirror node is slow, ~6 s per call from here, so a cold build takes ~25 s).
- Web (`web/src/data/live.tsx`): `DataProvider` wraps the /app routes, polls every 20 s, and falls back to the sample data when the API is down (top bar says "Sample data (engine API not reachable)"; "Live testnet data" otherwise). Wired pages: Overview, Teams, Team detail, Agent profile, Activity, Interventions, Settings. Not wired: marketing pages (Landing, Templates, How it works) and Builder keep sample data; buttons that act (Run epoch, Prune, Pause, Spawn) are unchanged.
- Interventions shows an honest empty state in live mode: the elder agent (Task 13) is not built, so there are no findings.
- Known limits: log times are UTC; "drawn" resets whenever an epoch re-sets the allowance; actions are not wired (they take 2-8 minutes on testnets).

## Agent tree page (/app/tree)
- `web/src/components/AgentTree.tsx` + `pages/app/Tree.tsx`, nav item "Agent tree". Built from the live agent list (parent links come from each agent's `parent` record), tidy-tree layout, one column per leaf, scrolls sideways inside its frame (page itself does not overflow at 375 px).
- Select a tank for its details (status, holds, limit, fitness, can/cannot, profile and team links). Dashed arcs show bred teams (win -> win-g1); paused agents have dashed rings, pruned ones are faded and hidden behind a "Show N pruned" toggle.
- Falls back to the sample tree when the API is down (the caption says so).

## Elder (Task 13) and dashboard actions
- Elder (`engine/src/agents/elder.ts`): pure `inspect()` plus `Elder.tick()` (reads HCS logs and allowances, posts new findings to the root's reports topic, remembers what it reported) and `elderFlags()` (root reads this epoch's findings). Checks: action-without-brief (high), onchain-reject (high), draw-over-80 (low), silent >2 epochs (low). Runner ticks it every 60 s.
- Live proof (`scripts/demo-elder.ts`): trader.win-g1-1 forced a 150 HBAR draw on a 50 HBAR allowance, Hedera rejected it (AMOUNT_EXCEEDS_ALLOWANCE), the elder filed a high `onchain-reject`, the root paused win-g1-1 (limit 0) in epoch 3 and bred win-g1-2 (paused teams do not count toward maxTeams).
- Actions API (`serve.ts` starts it with actions on; `ACTIONS=off` for read-only): POST /api/actions/epoch, /teams/:label/{prune,pause,limit}, /findings/:id/dismiss; GET /api/jobs[/:id]. One job at a time (shared signing key), 202 + poll. Guards: only the dashboard origin (localhost:5173) with `x-hatchery-action: 1`, or `x-hatchery-token` = ADMIN_TOKEN; foreign origins get 403 and no CORS grant. API binds 127.0.0.1.
- Web: top-bar note shows the running action, buttons disable while busy, data refreshes when the job ends. Prune asks for confirmation, Edit limit asks for a number. In sample mode the buttons do nothing, as before. Builder's Spawn stays a redirect: its blocks (news-api, saucerswap-swap, ...) do not exist in the engine yet.
- Run epoch from the dashboard uses a "held fitness" scorer (no job registered a real scorer), so it re-applies standings; real scores need a job's scorer or `scores` in the request body.
- Live check: clicking Run epoch ran epoch 4 in ~3.5 min (allocations demo 59, win 123, win-g1 68, win-g1-1 0 paused, win-g1-2 50; nothing pruned or bred).
