# Smart money and whales: follow the winners, explain them with the news

Date: 2026-12-06. Branch: v2. Status: approved in chat ("Approve, build it", "Yes, build it").

## Why

The user wants each desk's final call to come from two groups: one that follows the traders who are winning right now
in the desk's coin, and the news group, "after thorough planning and relating the trader choices with the news which
may be the reason". Old and very large whales (Satoshi-era wallets, the biggest holders) are tracked, but only inside
the news group.

## Goals

1. A **smart-money researcher** under every desk's intel, a durable agent like news and social, scored by the same
   Brier rule and cut/reborn by the same evolution rules.
2. **Whale tracking** inside the news researcher: whale headlines plus on-chain watchlists, fed in as extra news items.
3. **A planning decision at intel**: one model call relates the smart-money reading to the news forecasts, says
   whether they agree, and gives the desk's direction and confidence; confidence is cut on conflict; the reasoning
   is journaled (and so sealed). If the call fails, intel falls back to today's reputation-weighted merge.
4. The **social researcher keeps running but no longer feeds the decision**.

## Non-goals

- Copy-trading on Hyperliquid or any mainnet venue: the data is read only; money stays on the testnets.
- Paid data sources or API keys.

## Anti-goals

- Market makers counted as "smart money" (huge volume, tiny return).
- A slow or rate-limited data source stalling the engine: every read is cached, time-boxed and allowed to fail.
- Headline text reaching the planning call or the journal (only topics and numbers leave a research branch, as today).

## Approaches

1. **Deterministic smart-money reading, model only at intel (picked).** The researcher turns positions and fills into a
   number with no model call; the single model call is the planning step, where relating the two groups needs it.
   Cheap, reproducible, and its forecast is scored like the others.
2. A model call inside the smart-money researcher as well. Doubles model spend for a reading that is arithmetic.
3. Feed raw positions to intel and drop the researcher. Loses scoring and evolution for the smart-money group.

## Design

### Data (Hyperliquid public API, no key)

- Leaderboard `GET https://stats-data.hyperliquid.xyz/Mainnet/leaderboard` (~38 MB), refreshed every 6 h, in memory.
  Candidates *(builder call)*: account value >= $100k, month PnL > 0, weekly ROI in (0, 5), weekly PnL >= $10k,
  weekly volume < 200 x account value (excludes market makers); top 200 by weekly ROI.
- Positions `POST https://api.hyperliquid.xyz/info {type: clearinghouseState}` for the 200, cached 15 min and shared
  by all desks, 5 requests at a time. A probe found 66 of 200 holding ETH and 5 holding HBAR.
- 24 h fills `{type: userFillsByTime}` for the (at most 20) selected holders of a coin, cached 15 min.

### Reading

For the desk's coin, take the holders among the candidates, best weekly ROI first, at most 20. Each account:
`d = 0.7 x sign(position) + 0.3 x (24 h buy - sell notional) / (buy + sell notional)` (fills term 0 without fills),
weight `w = min(1, weekly ROI)`. `net = sum(w d) / sum(w)`. Forecast direction = sign(net), confidence =
`min(0.9, |net|) x min(1, n / 5)`. Fewer than 2 holders or `|net| < 0.05`: no forecast this tick. Topic
`smart money`; source hashes are sha256 of `address:coin:size` (at most 10).

### Smart-money researcher

Source `smart` (desk YAML `intel.sources` gains it; new desks get one from `spawnDesk`). Ticks every 300 s like other
researchers, spends no compute, posts to intel `reports` and `peers` and logs a numbers-only report. Live desks get one
through `scripts/add-researcher.ts <desk> smart` (new Hedera account under intel, log topic, added to the intel
`reports`/`peers` submit KeyList, ENS name queued).

### Whales in the news researcher

The durable news researcher adds up to 6 whale items to its headlines *(builder call)*, cached 15 min:
- whale headlines: Google News for `<asset name> whale` and `dormant bitcoin whale`;
- dormant BTC watchlist (addresses checked on mempool.space to hold large, long-unmoved balances): an item when one
  spent coins in the last 24 h;
- HBAR desks only: the largest HBAR accounts from the Hedera mirror node (balance >= 50M HBAR, up to 25); an item
  when one moved >= 5M HBAR net in 24 h.

### Planning decision at intel

Intel keeps each researcher's latest forecast of the current epoch. When new ones arrived and at most once per 240 s
*(builder call)* it builds three groups: smart (source smart), news (source news, including its branches), outside
(peer forecasts, half weight as today). Social is ignored. One model call gets the asset, each group's merged
direction/confidence and the news topics with their numbers, and replies JSON `{direction, confidence, relation:
agree|conflict|one-sided, reasoning <= 400 chars}`. The engine clamps: on conflict confidence <= 0.5; never above the
highest group confidence. Invalid reply or error: `mergeForecasts` over smart + news + outside. The report log entry
carries direction, confidence, relation, the group summaries and the reasoning.

## Constraints

Single writer of `data/`; testnets only; existing tests keep passing; each new rule has a failing test first.
