# Smart Money Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A smart-money researcher per desk (Hyperliquid winners in the desk's coin), whale items in the news
researcher, and an intel planning call that relates the two groups into the desk's decision.

**Architecture:** Data and the deterministic reading in `src/research/smartMoney.ts`; whale items in
`src/research/whales.ts`; the researcher tick in `src/research/smart.ts`; the planning call in `src/research/plan.ts`,
called by `intelTick`. Every fetch is injectable for tests, cached, time-boxed, and allowed to fail.

**Tech Stack:** TypeScript, vitest, Hedera SDK, public HTTP APIs (Hyperliquid, mempool.space, Hedera mirror, Google News RSS).

**Spec:** `docs/superpowers/specs/2026-12-06-smart-money-design.md`

## Global Constraints

- No API keys, no mainnet writes; Hyperliquid data is read only.
- Candidate filter: account value >= 100000, month PnL > 0, 0 < weekly ROI < 5, weekly PnL >= 10000, weekly volume < 200 x account value; top 200 by weekly ROI.
- Caches: leaderboard 6 h; positions and fills 15 min (shared across desks); whales 15 min. Every HTTP call has a 15 s timeout.
- Reading: d = 0.7 sign(size) + 0.3 fillsNet; w = min(1, weekly ROI); at most 20 holders; < 2 holders or |net| < 0.05 → no forecast; confidence = min(0.9, |net|) x min(1, n/5).
- Planning: at most one model call per intel per 240 s and only after new forecasts; conflict → confidence <= 0.5; never above the highest group confidence; fallback `mergeForecasts(smart + news + outside)`.
- Headline text never reaches the planning call or the journal. Social forecasts are not in the decision.
- Test command: `cd engine && npx vitest run`; typecheck `cd engine && npx tsc --noEmit -p .`.

## Review Focus

1. Hyperliquid down, slow, or returning junk: the researcher returns null and nothing throws into the runner. Test in Task 1.
2. A model reply that is not JSON, or has direction 0 / confidence > 1: fallback merge is used. Test in Task 4.
3. An intel that has only social forecasts posts nothing (social is out of the decision). Test in Task 4.
4. The add-researcher script run twice for the same desk must not create a second account. Test in Task 2.
5. A whale watchlist address that has never spent must not produce an item every tick. Test in Task 3.

---

### Task 1: Smart-money data and reading

**Files:** Create `engine/src/research/smartMoney.ts`; Test `engine/test/smartMoney.test.ts`.

**Interfaces — Produces:**
- `export interface SmartAccount { address: string; accountValue: number; weekRoi: number }`
- `export function pickCandidates(rows: unknown[]): SmartAccount[]` (filter + sort + top 200)
- `export interface HoldingRead { address: string; weekRoi: number; size: number; buyUsd: number; sellUsd: number }`
- `export function smartReading(holders: HoldingRead[]): { direction: 1 | -1; confidence: number; n: number; net: number } | null`
- `export function makeSmartMoney(f?: typeof fetch, nowMs?: () => number): { holdings(coin: 'ETH' | 'HBAR'): Promise<HoldingRead[]> }` — leaderboard/positions/fills with the caches above.

- [ ] Tests: filter excludes MM (volume 1000x), losing month, ROI >= 5, small accounts; top-200 cap; `smartReading` all-long → direction 1, confidence capped 0.9 and scaled by n/5; mixed → sign of weighted net; 1 holder → null; |net| < 0.05 → null; fills term moves `d`; `holdings` with a fake fetch selects only accounts holding the coin, max 20, best ROI first, fills read only for them; the leaderboard is fetched once within 6 h; a fetch that throws → `holdings` resolves `[]`.
- [ ] Run → FAIL (module missing). Implement. Run → PASS. tsc clean. Commit `feat(research): smart-money data from the Hyperliquid leaderboard`.

### Task 2: Smart-money researcher, source `smart`, live desks

**Files:** Create `engine/src/research/smart.ts`, `engine/scripts/add-researcher.ts`; Modify `engine/src/stack/desk.ts` (sources enum), `engine/src/agents/runner.ts` (dispatch), `engine/src/tree/spawnV2.ts` (export `addResearcher`), templates `sources: [news, social, smart]`; Test `engine/test/smart.test.ts`.

**Interfaces — Consumes:** `makeSmartMoney`, `smartReading` (Task 1). **Produces:**
- `export async function smartTick(deps: { ctx: EngineCtx; epoch: number; smart: { holdings(c): Promise<HoldingRead[]> } }, name: string): Promise<Forecast | null>`
- `export async function addResearcher(ctx: EngineCtx, desk: string, source: 'news' | 'social' | 'smart'): Promise<AgentNode>` — returns the existing active node if there is one.

- [ ] Tests: a desk spawned from a template with `smart` has `smart.intel.<desk>` with `source`/topic `smart`; `smartTick` posts a forecast (topic `smart money`, ≤ 10 hashes) to intel reports and peers and logs a numbers-only report; no holders → null, nothing posted; a pruned/stopped node → null; spends no compute; `addResearcher` creates the account, log topic, updates the reports and peers submit keys (calls `updateSubmitKey` twice) and is idempotent; runner ticks a `smart` researcher through `smartTick` (not `researchTick`).
- [ ] Run → FAIL. Implement. Run → PASS. Commit `feat(research): smart-money researcher per desk`.

### Task 3: Whales in the news researcher

**Files:** Create `engine/src/research/whales.ts`; Modify `engine/src/research/researcher.ts`; Test `engine/test/whales.test.ts`.

**Produces:** `export function makeWhales(f?: typeof fetch, nowMs?: () => number): { items(asset: 'ETH' | 'HBAR'): Promise<SourceItem[]> }`; `ResearchDeps.whales?`.

- [ ] Tests (fake fetch): whale headlines come from Google News for `<asset> whale` and `dormant bitcoin whale`; a watchlist address with an outgoing spend in the last 24 h yields one item, one without yields none; for HBAR an account whose 24 h balance change is >= 5M HBAR yields an item, ETH desks never read Hedera; at most 6 items; cached 15 min; a failing source is skipped; the durable news researcher sends whale titles to its model with the headlines, social and task nodes do not.
- [ ] Run → FAIL. Implement (verify watchlist addresses live on mempool.space first). Run → PASS. Commit `feat(research): whale tracking in the news researcher`.

### Task 4: Planning decision at intel

**Files:** Create `engine/src/research/plan.ts`; Modify `engine/src/agents/desk.ts` (`intelTick`); Test `engine/test/plan.test.ts` and `engine/test/traders.test.ts` (intel tests).

**Produces:** `export async function planDecision(llm: Llm, asset, groups: { smart: Forecast | null; news: { topic: string; direction: number; confidence: number; rep: number }[]; newsMerged: Forecast | null; outside: Forecast | null }): Promise<{ direction: 1 | -1; confidence: number; relation: 'agree' | 'conflict' | 'one-sided'; reasoning: string; fallback: boolean } | null>`

- [ ] Tests: agree → model's numbers kept (clamped to the highest group confidence); conflict → confidence <= 0.5; garbage reply → fallback merge, `fallback: true`; only social forecasts → intel posts nothing; throttle: two ticks 10 s apart with new forecasts → one model call; the report log has `relation` and `reasoning` and no headline text; existing intel tests still pass.
- [ ] Run → FAIL. Implement. Run → PASS. Commit `feat(intel): plan the desk call from smart money and news`.

### Task 5: Live

- [ ] Run `scripts/add-researcher.ts <desk> smart` for the five live desks; short live run; confirm smart forecasts on intel reports, planning reports with reasoning, no tick errors; final whole-branch review; push.
