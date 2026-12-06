# Walkthrough: from sign-in to a running agent tree

Every screenshot below is the live deployment (<https://hatchery-iota.vercel.app>, API on Render), signed in as the
test account `deskpilot.hatchery.eth`, taken on 7 Dec 2026. Each step says what you see, what to do, and what happens
behind it. Testnets only: nothing here touches real money.

What you need: MetaMask, and a little testnet money in it, either Sepolia ETH (from a Sepolia faucet) or Hedera
testnet HBAR (from the [Hedera portal faucet](https://portal.hedera.com/faucet)). The wallet pays nothing to sign
in; it pays only for the deposits you make later.

1. [The landing page](#1-the-landing-page)
2. [Sign in with MetaMask](#2-sign-in-with-metamask)
3. [Pick a username: your tree is created](#3-pick-a-username-your-tree-is-created)
4. [The Overview and "Getting started"](#4-the-overview-and-getting-started)
5. [Start a desk](#5-start-a-desk)
6. [Fund the desk](#6-fund-the-desk)
7. [The first epoch hands the money to your traders](#7-the-first-epoch-hands-the-money-to-your-traders)
8. [Watch it run: tree, activity, risk](#8-watch-it-run-tree-activity-risk)
9. [Interventions: what changed and what the elder noticed](#9-interventions)
10. [Proofs: check any decision yourself](#10-proofs-check-any-decision-yourself)
11. [ENS search and agent pages](#11-ens-search-and-agent-pages)
12. [Pause, resume, withdraw, make private](#12-pause-resume-withdraw-make-private)
13. [When something looks stuck](#13-when-something-looks-stuck)

---

## 1. The landing page

![Landing page](screenshots/01-landing.png)

The public site explains the idea: governed teams of agents, named on ENS, capped by Hedera, checked by a Uniswap v4
hook. **How it works** walks through the tree and its rules; **Templates** shows the two desks; **API** documents the
HTTP API. **Start a desk** and **Open dashboard** both lead to sign-in: there is no demo dashboard, every tree on the
site belongs to a real signed-in user.

![How it works](screenshots/02-how-it-works.png)

## 2. Sign in with MetaMask

![Sign in](screenshots/03-signin.png)

Two choices, both MetaMask:

- **MetaMask, Ethereum Sepolia**: your Sepolia address owns your username on ENS.
- **Hedera, MetaMask on Hedera Testnet** (chain 296): your address must already be a Hedera testnet account (the
  Hedera portal creates one for a MetaMask address).

What happens: the site asks MetaMask to switch to that network, then asks the API for a one-time nonce and has you
sign a [Sign-In with Ethereum (EIP-4361)](https://eips.ethereum.org/EIPS/eip-4361) message. The message names the
site's origin, the chain, the nonce and a 10-minute expiry. **It is a signature, not a transaction: no gas, nothing
moves.** The API checks the signature, that the origin is an allowed site (`PLATFORM_ORIGINS`), that the nonce is
unused and unexpired, and returns a session token valid for 7 days (an HMAC over your address, signed with
`PLATFORM_SECRET`). Sign-in is rate-limited per IP.

## 3. Pick a username: your tree is created

The first time an address signs in, the site asks for a username: 3 to 20 characters, lowercase letters, digits and hyphens, starting with a letter (a few names such as `admin`, `elder` or `hatchery` are reserved). The
signup screen shows a running timer and the note *"Please wait, this takes a while"*, because real chain work
happens now:

1. **ENS.** `<username>.hatchery.eth` is registered on Sepolia (ENSv2), with an `addr` record and a
   `hatchery.owner` text record pointing at your address. This is the only step you wait on for ENS.
2. **Hedera root.** A new Hedera testnet account for your root agent, with a key list `[rootKey, operatorKey]`,
   its log topics (HCS, with submit keys), and a small HBAR fee float.
3. **Permanent agents.** The elder, warden, notary and embassy (with its scout and purse) are created under the root.
   Their ENS names go into your tree's **ENS queue** and are written in the background, so signup does not wait
   for them.
4. Your status becomes `ready` and the platform starts your tree's engine.

Signup took 53 seconds in the live test. To protect the operator's testnet funds, signups are capped: one at a time,
a daily maximum, a total user cap, and your wallet must hold some testnet money of its own (0.005 Sepolia ETH, or
5 HBAR).

`hatchery.eth` itself is only a name, not an agent: it does nothing. Your root, `<username>.hatchery.eth`, is the
top of your tree.

## 4. The Overview and "Getting started"

![Overview](screenshots/04-overview.png)

The Overview is your home page. From the top:

- **Status bar** (on every page): your tree, how many agents are active, when an agent last did something, the last
  epoch and when the page last refreshed (every 10 seconds). Times are in your local time zone.
- **Getting started**: four steps, each with its state worked out from your live tree: *Start a desk*, *Fund it*,
  *First epoch hands the money to your traders*, *Watch your agents live*. Each step says what it does before you do
  it. When all are done it folds into one line ("Your tree is set up").
- **Desks**: the two desks you can run, with their controls and funding (next two steps).
- **Visibility**: make your tree public (default) or private.
- **Live feed**: the latest meaningful events.

## 5. Start a desk

A **desk** is a team of agents that trades one market. Nothing starts by itself; you choose:

| Desk | Network | Trades | Needs |
|---|---|---|---|
| **HBAR desk** (`hbar-desk`) | Hedera Testnet (chain 296) | HBAR: spot on HatchAMM, long/short on HatchPerp, limit orders on HatchBoard | tUSD (capital) + HBAR (fees) |
| **ETH desk** (`eth-desk`) | Ethereum Sepolia (chain 11155111) | ETH: the tETH/tUSD Uniswap v4 pool, through the FleetGuard hook | tUSD (capital) + Sepolia ETH (gas) |

Press **Start** (the text above the button says what it creates). Starting is free for you: the platform pays for the
accounts. Behind it, a background job creates the desk and its agents: **intel** with its **news**,
**smart** and **social** researchers, and the traders (**spot**, **buyer**, and **perps** on Hedera), each with its
own Hedera account and ENS name, and on Sepolia an ERC-8004 identity and a FleetGuard registry entry. The first ETH
desk start also creates your own **Sepolia root wallet**. The running engine picks the desk up without a restart. When the start finishes (a few
minutes), a dialog, *Your HBAR/ETH desk is live*, says what now runs and what to do next. Pause and resume each
confirm with a dialog too.

## 6. Fund the desk

Each desk card shows where its money goes and what it holds:

- **Send to**: the address of your root on that network (a Hedera long-zero EVM address for the HBAR desk, your Sepolia
  root wallet for the ETH desk), with Copy and an explorer link.
- **Free tUSD**: deposited, waiting in the root. **Allocated**: handed to the traders. **HBAR/ETH for fees**: pays the
  agents' transactions.

Three MetaMask buttons, each explained above itself:

1. **Get 300 test tUSD** mints test tUSD into your own wallet (the mock token's public `mint`; no real value).
2. **Deposit tUSD** sends tUSD from your wallet to the desk's address.
3. **Deposit HBAR / Deposit ETH** sends the fee money.

MetaMask switches to the right network first. On Sepolia the site suggests a low fee (0.1 gwei tip, 0.5 gwei max), so
your wallet needs very little ETH reserved. Money never crosses networks: Hedera tUSD funds only the HBAR desk,
Sepolia tUSD only the ETH desk.

**Deposit enough fee money.** The root pays for the transactions that hand tUSD to the traders and tops up their
fees. With less than about 3 HBAR or 0.002 ETH in the root, the epoch skips that network and the tUSD stays free.
The desk card then shows a red note saying so. Deposit at least 10 HBAR or 0.005 Sepolia ETH.

## 7. The first epoch hands the money to your traders

![Desks page](screenshots/05-desks.png)

The **Desks** page shows each desk's money and traders in one place, and when the next epoch runs. Every 30 minutes
an **epoch**:

1. values every trader at the on-chain price,
2. applies stop-loss and take-profit,
3. scores traders (profit) and researchers (did their forecast call the real price move?),
4. cuts agents that keep doing badly and rebirths each as a mutated experiment,
5. splits the money down the tree by reputation: each root's **free tUSD joins the split** for its own network and
   reaches the traders as allowances (Hedera allowances, ERC-20 `approve` on Sepolia),
6. seals the epoch's journal into a Merkle root posted on Hedera.

In the screenshot both desks have 300 tUSD allocated: 100 to each HBAR trader, 150 to each ETH trader. Each trader may
risk 20 % of its cushion above a floor (the "May risk" column).

## 8. Watch it run: tree, activity, risk

![Agent tree](screenshots/06-tree.png)

**Agent tree**: the live tree under your root, refreshed every 10 seconds. Only agents that are running are shown
(retired research branches and pruned agents are left out). Click any agent for its page.

![Activity](screenshots/07-activity.png)

**Activity**: what your agents did, newest first, in your local time. Each line is a message on that agent's Hedera
topic. *Meaningful events* (default) hides routine lines such as `decision: none` (a trader not confident enough to
act, the usual case) and researchers' raw forecasts; *Show all* brings them back. Typical lines: an **intel plan**
("down 0.48, one-sided"), the desk's **brief** to its traders, a trader's **action** or **refused** (a guard said no:
here `stale-oracle`, the price feed was too old to trade on), and **epoch** summaries.

![Risk](screenshots/09-risk.png)

**Risk**: the tree's risk factor ρ (each stop-loss multiplies it by 0.8, each clean epoch adds 5 % back, up to 1) and,
per desk, each trader's baseline, floor, value and how much it may risk. Spot and buyer traders are capped at 1x on
chain; only perps may use leverage (max 3x).

## 9. Interventions

![Interventions](screenshots/08-interventions.png)

Two sections:

- **Changes to your tree**: desk starts, pauses, resumes and withdrawals you made (**You**), and stop-losses,
  take-profits and agents cut and reborn by the platform (**Platform**), newest first.
- **What the elder noticed**: the elder watches the other agents and reports anything unusual. Each finding shows its
  severity, the check in plain words, and what it means. Example: *Allowance over 80 % used* is normal right after an
  epoch hands a trader money; *Rejected on-chain* means a chain refused a transaction and nothing moved.

## 10. Proofs: check any decision yourself

![Proofs](screenshots/10-proofs.png)

Every journal entry of an epoch (decisions, trades, reports, reallocations, findings) is a leaf of a Merkle tree
(keccak256 of canonical JSON, sorted pairs). When the epoch ends the notary posts the root to your root's Hedera topic
(**Seal message** links to it). **Show decisions** lists an epoch's leaves; **Verify** fetches a leaf's Merkle path
from the API and **re-hashes it in your browser** against the sealed root, so you don't have to trust the page.

## 11. ENS search and agent pages

![ENS search](screenshots/11-ens-search.png)

**ENS search** (works signed out too) searches the names of every public tree on the platform. Here `eth-desk` finds
31 names in two users' trees, including short-lived debaters (`bear-…`) that were pruned after their debate.

![Agent page](screenshots/12-agent.png)

An **agent page** shows the agent's live ENS records read from Sepolia (role, parent, limit, reputation, generation,
its Hedera account as an ENSIP-11 address, its ERC-8004 registration as an ENSIP-25 record), what it can and cannot do,
and links to check it yourself on HashScan, Etherscan and the ENS app.

## 12. Pause, resume, withdraw, make private

- **Pause** a desk (Overview, desk card): its agents stop researching and trading and it is left out of the money split
  and the evolution; the warden's stop-loss still guards open positions. **Resume** brings it back. No wallet needed.
- **Withdraw** (desk card): sends the root's free tUSD, or its HBAR/ETH above a small reserve, back to the address you
  signed in with. The root signs and pays the fee; no MetaMask prompt. tUSD already allocated to traders stays with
  them until an epoch returns it.
- **Visibility**: a private tree disappears from search and from every public read of your tree (others get "not
  found"); its ENS names stay public on chain, as everything on chain does.

## 13. When something looks stuck

| What you see | Why | What to do |
|---|---|---|
| Free tUSD stays free after an epoch; red note under the balances | The root has too little HBAR/ETH to send the allowance transactions | Deposit 10 HBAR or 0.005 Sepolia ETH; the next epoch hands it out |
| "Another signup in progress" | One signup runs at a time on the platform | Wait a minute and try again |
| Signup refused for funds | Your wallet must hold 0.005 Sepolia ETH or 5 HBAR | Use a faucet, then retry |
| MetaMask "not authorized" (4100) on Hedera | MetaMask permissions are per network | The site re-requests permission; approve it in MetaMask |
| MetaMask "insufficient funds" | The wallet lacks gas on that network | Get testnet ETH/HBAR from a faucet |
| Traders show `refused: stale-oracle` | The keeper has not refreshed the oracle price recently | Nothing on your side; trades resume when the keeper posts a fresh price |
| Times look hours off | (fixed) Times are shown in your local time zone | Reload the page |
