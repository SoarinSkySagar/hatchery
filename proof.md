# Proof: perf1 profit and loss

**Result: +$2.38 on $1296.11 (+0.18 %) over 4.86 hours**, 5 desks, 13 trading agents, 5 Dec 2026
12:27 → 17:17 UTC. Testnet money only (Hedera testnet and Ethereum Sepolia, mock tUSD / tETH tokens, prices mirrored
from real ETH and HBAR prices by the keeper).

Everything below can be checked without trusting the engine:

1. **Balances before and after** are read straight from the two chains at fixed blocks ([§1](#1-balances-on-chain-before-and-after)).
2. **Money the tree moved between agents** during the run is logged at every epoch and adds up exactly ([§2](#2-money-moved-by-the-tree)).
3. **Every epoch's journal is sealed** as a Merkle root posted on Hedera; all 20 recompute and match ([§3](#3-merkle-seals-on-hedera)).
4. **Every trade** has a Merkle proof into a sealed root and a successful on-chain transaction ([§4](#4-every-trade-with-its-proof)).

## The result

Profit = value at the end − (value at the start + money the tree moved in). The tree moves money between its traders at
each epoch (and returns some to the root), so that money is not counted as profit or loss.

| Desk | Start (on chain) | Moved in by the tree | Adjusted start | End (on chain) | Profit / loss | Holding the coin |
|---|---|---|---|---|---|---|
| hbar-desk | $261.76 | −$43.31 | $218.45 | $218.97 | **+$0.52** (+0.24 %) | +3.81 % |
| eth-desk | $219.49 | +$29.88 | $249.37 | $247.00 | **−$2.37** (−0.95 %) | −2.19 % |
| hbar-price | $284.39 | −$19.69 | $264.70 | $264.97 | **+$0.27** (+0.10 %) | +3.81 % |
| hbar-bold | $204.01 | +$31.15 | $235.16 | $239.55 | **+$4.39** (+1.87 %) | +3.81 % |
| eth-price | $349.69 | −$21.26 | $328.43 | $328.00 | **−$0.43** (−0.13 %) | −2.19 % |
| **Total** | $1319.34 | −$23.23 | $1296.11 | $1298.49 | **+$2.38** (+0.18 %) | |

"Holding the coin" is what simply holding the desk's asset (HBAR or ETH) would have returned over the same time.
Prices at the start / end: HBAR $0.04360819 → $0.04527131, ETH $1339.74 → $1310.36.

The engine's own report for the same moment (line 58 of [reports.jsonl](docs/proofs/perf1/reports.jsonl), 2026-12-05T17:17:29.018Z) gives
the same end values to the cent; the on-chain start values differ from the engine's by at most $0.01 (rounding).

## 1. Balances on chain, before and after

Read at the last block at or before each time, with [`engine/scripts/proof-snapshot.ts`](engine/scripts/proof-snapshot.ts). Full output with every part: [onchain-snapshot.json](docs/proofs/perf1/onchain-snapshot.json).

| | Hedera testnet block | Sepolia block |
|---|---|---|
| Before (12:27:00 UTC) | [43962234](https://hashscan.io/testnet/block/43962234) | [12275932](https://sepolia.etherscan.io/block/12275932) |
| After (17:17:29 UTC) | [43970769](https://hashscan.io/testnet/block/43970769) | [12277178](https://sepolia.etherscan.io/block/12277178) |

A trader's capital = tUSD it holds + tUSD the root still lets it draw (ERC-20 allowance) + its HBAR above a 2 HBAR gas
reserve, or its tETH, at the on-chain oracle price + its perp equity. The explorer pages below show each account's full
transaction history.

| Trader | Chain | Account | Before | After |
|---|---|---|---|---|
| spot.hbar-desk | hedera | [0.0.11734946](https://hashscan.io/testnet/account/0.0.11734946) | $59.90 | $51.07 |
| perps.hbar-desk | hedera | [0.0.11734947](https://hashscan.io/testnet/account/0.0.11734947) | $86.87 | $72.91 |
| buyer.hbar-desk | hedera | [0.0.11734949](https://hashscan.io/testnet/account/0.0.11734949) | $114.99 | $94.99 |
| spot.eth-desk | sepolia | [0xf15411…84da](https://sepolia.etherscan.io/address/0xf15411211ff145b911e12742a5854398d2b584da) | $101.49 | $111.00 |
| buyer.eth-desk | sepolia | [0x813fda…f7cd](https://sepolia.etherscan.io/address/0x813fda48101e5c837741f7f55f42b9b2a729f7cd) | $118.00 | $136.00 |
| spot.hbar-price | hedera | [0.0.11740497](https://hashscan.io/testnet/account/0.0.11740497) | $106.41 | $98.99 |
| perps.hbar-price | hedera | [0.0.11740498](https://hashscan.io/testnet/account/0.0.11740498) | $84.99 | $78.99 |
| buyer.hbar-price | hedera | [0.0.11740499](https://hashscan.io/testnet/account/0.0.11740499) | $92.99 | $86.99 |
| spot.hbar-bold | hedera | [0.0.11740598](https://hashscan.io/testnet/account/0.0.11740598) | $62.05 | $71.94 |
| perps.hbar-bold | hedera | [0.0.11740599](https://hashscan.io/testnet/account/0.0.11740599) | $54.96 | $66.62 |
| buyer.hbar-bold | hedera | [0.0.11740600](https://hashscan.io/testnet/account/0.0.11740600) | $87.00 | $100.99 |
| spot.eth-price | sepolia | [0xe87a5f…a986](https://sepolia.etherscan.io/address/0xe87a5f309d518abb8448e60f013513188b9aa986) | $171.69 | $160.00 |
| buyer.eth-price | sepolia | [0x8e9738…c01b](https://sepolia.etherscan.io/address/0x8e973841163616c4d00e1e1615183d41696ec01b) | $178.00 | $168.00 |

Contracts read: Hedera tUSD [0x13d3…07D2](https://hashscan.io/testnet/contract/0x13d31D271FC7405e95e0654caF49Fd7e283a07D2),
oracle [0x89d4…AD09](https://hashscan.io/testnet/contract/0x89d4AB565b59fa878eca7e111e7Fd13B714EAD09),
perps [0xF2E7…4C87](https://hashscan.io/testnet/contract/0xF2E73fC0F89311aC620e041262e08e93cB0b4C87);
Sepolia tUSD [0x6062…9F0E](https://sepolia.etherscan.io/address/0x60620890C211EA4dE6c926b2b812746ee9449F0E),
tETH [0xb530…2772](https://sepolia.etherscan.io/address/0xb5301f46d5403201d445DEeFbD0F83fA1Cd62772),
oracle [0xb1a1…29d](https://sepolia.etherscan.io/address/0xb1a131807a78562d4533a13d072211c7495d529d).

## 2. Money moved by the tree

At every epoch the root rebalances money between traders by reputation (and the risk rules). Each epoch's moves are in
[epoch-flows.jsonl](docs/proofs/perf1/epoch-flows.jsonl) (`flows`, USD per trader; positive = moved in). Summed over the 20 epochs
that finished before 17:17:29 UTC:

| Desk | Moved in (sum of flows) | Engine report `fundedUsd` |
|---|---|---|
| hbar-desk | −$43.31 | −$43.31 |
| eth-desk | +$29.88 | +$29.88 |
| hbar-price | −$19.69 | −$19.69 |
| hbar-bold | +$31.15 | +$31.15 |
| eth-price | −$21.26 | −$21.26 |

On chain these moves are the root's `approve` calls and the traders' tUSD transfers back to the root, visible in each
account's history above.

## 3. Merkle seals on Hedera

Every journal entry of an epoch (decisions, trades, reports, reallocations, findings) is a leaf; leaf =
keccak256(canonical JSON), pairs hashed in sorted order ([`engine/src/proofs/merkle.ts`](engine/src/proofs/merkle.ts)).
The notary posts `{kind: "seal", epoch, root, leaves}` to the root agent's log topic
[0.0.11718170](https://hashscan.io/testnet/topic/0.0.11718170) on Hedera. The journals are in [journal/](docs/proofs/perf1/journal);
[`engine/scripts/proof-epochs.ts`](engine/scripts/proof-epochs.ts) rebuilds each tree and compares it with the message read back
from the public mirror node. Full output: [merkle.json](docs/proofs/perf1/merkle.json).

| Epoch | Leaves | Root | Seal message on Hedera | Recomputed root matches |
|---|---|---|---|---|
| 22 | 4464 | `0x5c16e4ebe6b4aa7e…` | [#58](https://hashscan.io/testnet/transaction/1796474550.898983104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/58) | ✓ |
| 23 | 2031 (+1 late) | `0x56a0c44b96ddaf45…` | [#60](https://hashscan.io/testnet/transaction/1796475256.204976389) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/60) | ✓ |
| 24 | 1662 | `0xb6f864e27a3dafbc…` | [#62](https://hashscan.io/testnet/transaction/1796476492.979204104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/62) | ✓ |
| 25 | 3173 | `0x42524233563d2d95…` | [#64](https://hashscan.io/testnet/transaction/1796477045.415549821) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/64) | ✓ |
| 26 | 573 | `0x5313295f3f36a309…` | [#66](https://hashscan.io/testnet/transaction/1796477584.817400900) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/66) | ✓ |
| 27 | 465 | `0x59f797c8d4229841…` | [#68](https://hashscan.io/testnet/transaction/1796478989.757106104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/68) | ✓ |
| 28 | 103 | `0x51095e421e15b1a3…` | [#70](https://hashscan.io/testnet/transaction/1796479436.543292104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/70) | ✓ |
| 29 | 34 | `0xc17edf8861e5c461…` | [#72](https://hashscan.io/testnet/transaction/1796480057.996961104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/72) | ✓ |
| 30 | 30 | `0x0cdc495d050f2a00…` | [#74](https://hashscan.io/testnet/transaction/1796480994.753190806) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/74) | ✓ |
| 31 | 65 | `0x0aaa785b6946f5f3…` | [#77](https://hashscan.io/testnet/transaction/1796481932.621427104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/77) | ✓ |
| 32 | 34 | `0xcfa9489f24fca9e2…` | [#79](https://hashscan.io/testnet/transaction/1796482458.323215104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/79) | ✓ |
| 33 | 8 | `0x979307f32264bb4a…` | [#82](https://hashscan.io/testnet/transaction/1796483642.684795534) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/82) | ✓ |
| 34 | 98 | `0x91c1f7d80023232d…` | [#90](https://hashscan.io/testnet/transaction/1796484454.430287104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/90) | ✓ |
| 35 | 63 | `0x1f6aec24104539c8…` | [#92](https://hashscan.io/testnet/transaction/1796485361.325146104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/92) | ✓ |
| 36 | 42 | `0xfc09dfe25bb016bc…` | [#95](https://hashscan.io/testnet/transaction/1796486791.088309104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/95) | ✓ |
| 37 | 64 | `0xf05d855b3e445654…` | [#97](https://hashscan.io/testnet/transaction/1796487968.908886703) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/97) | ✓ |
| 38 | 8 | `0x39287693b7ee6113…` | [#99](https://hashscan.io/testnet/transaction/1796488400.654850104) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/99) | ✓ |
| 39 | 53 | `0x5d13b881ac976320…` | [#101](https://hashscan.io/testnet/transaction/1796489610.367421604) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/101) | ✓ |
| 40 | 47 | `0x34c9f5f8feebe67a…` | [#103](https://hashscan.io/testnet/transaction/1796490161.275149666) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/103) | ✓ |
| 41 | 43 | `0x1f8a5d476c15b03e…` | [#105](https://hashscan.io/testnet/transaction/1796490882.109037431) · [mirror](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/105) | ✓ |
| 42 | 34 | `0x4f037d6cb1e7376f…` | not sealed (run ended) | – |

Epoch 23: one trader decision was written to the journal 4 seconds after the seal was computed. The seal covers the
first 2,031 entries, which match; the late entry (a decision, not a trade) is not covered. Epoch 42 was still open when
the measurement was taken and the run stopped before sealing it; no trade falls in it before 17:17:29 UTC.

## 4. Every trade, with its proof

79 trades were made between the two snapshots. For each: its journal entry is a leaf in a sealed epoch (Merkle
proof checked against the root on Hedera) and its transaction succeeded on chain (checked through the Hedera mirror
node and a Sepolia node: [tx-status.json](docs/proofs/perf1/tx-status.json)).

| Time (UTC) | Trader | Action | Size | Transaction | Leaf | Proof ✓ and tx succeeded |
|---|---|---|---|---|---|---|
| 12:28:15 | spot.hbar-desk | sell | $0.13 | [0.0.11734946@1796473693…](https://hashscan.io/testnet/transaction/1796473693.875485104) | `e22-1564` | ✓ |
| 12:28:16 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796473694…](https://hashscan.io/testnet/transaction/1796473694.719012485) | `e22-1570` | ✓ |
| 12:28:30 | spot.eth-desk | sell | $33.23 | [0x8cbfb96b…](https://sepolia.etherscan.io/tx/0x8cbfb96bb93704d635efccccceb7589c1fd2019725f525e3d4f6301f970a41db) | `e22-1637` | ✓ |
| 12:32:03 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796473923…](https://hashscan.io/testnet/transaction/1796473923.040168917) | `e22-2607` | ✓ |
| 12:33:21 | spot.hbar-desk | sell | $0.13 | [0.0.11734946@1796473999…](https://hashscan.io/testnet/transaction/1796473999.882945546) | `e22-2840` | ✓ |
| 12:33:24 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796474002…](https://hashscan.io/testnet/transaction/1796474002.793147104) | `e22-2850` | ✓ |
| 12:33:51 | spot.eth-desk | sell | $1.97 | [0xe95091c5…](https://sepolia.etherscan.io/tx/0xe95091c5d6fbf7b0d61583ae285c6c372fab0f287438682a9f68097400e5c386) | `e22-2929` | ✓ |
| 12:37:12 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796474231…](https://hashscan.io/testnet/transaction/1796474231.578943016) | `e22-3519` | ✓ |
| 12:38:29 | spot.hbar-desk | sell | $0.13 | [0.0.11734946@1796474309…](https://hashscan.io/testnet/transaction/1796474309.379511226) | `e22-3734` | ✓ |
| 12:38:32 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796474311…](https://hashscan.io/testnet/transaction/1796474311.343228095) | `e22-3743` | ✓ |
| 12:42:23 | spot.hbar-price | sell | $0.13 | [0.0.11740497@1796474542…](https://hashscan.io/testnet/transaction/1796474542.379041431) | `e22-4446` | ✓ |
| 12:42:42 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796474561…](https://hashscan.io/testnet/transaction/1796474561.584561449) | `e23-37` | ✓ |
| 12:42:43 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796474562…](https://hashscan.io/testnet/transaction/1796474562.837872030) | `e23-38` | ✓ |
| 12:42:57 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796474576…](https://hashscan.io/testnet/transaction/1796474576.186804304) | `e23-78` | ✓ |
| 12:46:53 | spot.eth-desk | buy | $47.37 | [0x276d6589…](https://sepolia.etherscan.io/tx/0x276d658924ca318a4c8765ef0ff682e5cf7f4bb21c941ec991234fd68c9c6222) | `e23-757` | ✓ |
| 12:48:02 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796474881…](https://hashscan.io/testnet/transaction/1796474881.439041104) | `e23-943` | ✓ |
| 12:48:07 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796474887…](https://hashscan.io/testnet/transaction/1796474887.497213187) | `e23-960` | ✓ |
| 12:48:11 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796474891…](https://hashscan.io/testnet/transaction/1796474891.278919176) | `e23-971` | ✓ |
| 12:49:06 | perps.hbar-bold | short | margin $3.01 | [0.0.11740599@1796474945…](https://hashscan.io/testnet/transaction/1796474945.778960401) | `e23-1133` | ✓ |
| 12:53:15 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796475194…](https://hashscan.io/testnet/transaction/1796475194.348172136) | `e23-1856` | ✓ |
| 12:53:15 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796475194…](https://hashscan.io/testnet/transaction/1796475194.048145369) | `e23-1858` | ✓ |
| 12:53:19 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796475197…](https://hashscan.io/testnet/transaction/1796475197.708408104) | `e23-1868` | ✓ |
| 12:54:18 | perps.hbar-bold | long | margin $4 | [0.0.11740599@1796475257…](https://hashscan.io/testnet/transaction/1796475257.519181104) | `e24-11` | ✓ |
| 12:54:28 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796475267…](https://hashscan.io/testnet/transaction/1796475267.668377130) | `e24-41` | ✓ |
| 12:54:28 | spot.hbar-price | sell | $0.13 | [0.0.11740497@1796475268…](https://hashscan.io/testnet/transaction/1796475268.156016648) | `e24-43` | ✓ |
| 12:54:31 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796475270…](https://hashscan.io/testnet/transaction/1796475270.253104104) | `e24-50` | ✓ |
| 12:59:47 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796475586…](https://hashscan.io/testnet/transaction/1796475586.439189321) | `e24-1035` | ✓ |
| 12:59:50 | spot.hbar-desk | sell | $0.13 | [0.0.11734946@1796475590…](https://hashscan.io/testnet/transaction/1796475590.099116838) | `e24-1042` | ✓ |
| 12:59:58 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796475597…](https://hashscan.io/testnet/transaction/1796475597.359052080) | `e24-1067` | ✓ |
| 13:00:16 | spot.eth-price | buy | $59.37 | [0xf33a8a0b…](https://sepolia.etherscan.io/tx/0xf33a8a0b8dedc8d76bd57384533b633b468dbad8660da2b0d52d5b5bfc81f71a) | `e24-1127` | ✓ |
| 13:03:14 | spot.hbar-price | sell | $0.13 | [0.0.11740497@1796475792…](https://hashscan.io/testnet/transaction/1796475792.848140104) | `e25-29` | ✓ |
| 13:03:14 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796475793…](https://hashscan.io/testnet/transaction/1796475793.628194434) | `e25-31` | ✓ |
| 13:03:16 | spot.eth-price | sell | $50.63 | [0x15d51035…](https://sepolia.etherscan.io/tx/0x15d510353f291d8c63dbc24f34be8a14ca509f0290cf06a5886ead5cb5daa60a) | `e25-35` | ✓ |
| 13:03:16 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796475794…](https://hashscan.io/testnet/transaction/1796475794.948145104) | `e25-37` | ✓ |
| 13:08:22 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796476101…](https://hashscan.io/testnet/transaction/1796476101.668757103) | `e25-961` | ✓ |
| 13:08:28 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796476107…](https://hashscan.io/testnet/transaction/1796476107.479115272) | `e25-972` | ✓ |
| 13:08:33 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796476112…](https://hashscan.io/testnet/transaction/1796476112.279139293) | `e25-985` | ✓ |
| 13:08:39 | spot.eth-price | sell | $8.48 | [0x1864e3a6…](https://sepolia.etherscan.io/tx/0x1864e3a699866985d1b6c71f603bfc1ac639aa613212e505154f2622f73b9122) | `e25-1003` | ✓ |
| 13:13:34 | spot.hbar-price | buy | $0.13 | [0.0.11740497@1796476413…](https://hashscan.io/testnet/transaction/1796476413.248041104) | `e25-1859` | ✓ |
| 13:13:35 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796476413…](https://hashscan.io/testnet/transaction/1796476413.839190104) | `e25-1862` | ✓ |
| 13:13:40 | spot.hbar-desk | sell | $0.13 | [0.0.11734946@1796476420…](https://hashscan.io/testnet/transaction/1796476420.139231104) | `e25-1874` | ✓ |
| 13:18:46 | spot.hbar-price | sell | $0.13 | [0.0.11740497@1796476725…](https://hashscan.io/testnet/transaction/1796476725.128712104) | `e25-2594` | ✓ |
| 13:18:51 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796476730…](https://hashscan.io/testnet/transaction/1796476730.168905230) | `e25-2605` | ✓ |
| 13:19:28 | spot.eth-desk | sell | $41.3 | [0x09940e86…](https://sepolia.etherscan.io/tx/0x09940e860dc3adbc855a34e6a4f00262590cbde864b856883fb1ebcdc0719f8c) | `e25-2672` | ✓ |
| 13:23:52 | spot.hbar-price | sell | $0.13 | [0.0.11740497@1796477031…](https://hashscan.io/testnet/transaction/1796477031.319339104) | `e25-3158` | ✓ |
| 13:24:04 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796477043…](https://hashscan.io/testnet/transaction/1796477043.143158362) | `e26-3` | ✓ |
| 13:24:27 | spot.eth-desk | sell | $3.96 | [0x24bc49fd…](https://sepolia.etherscan.io/tx/0x24bc49fd6a1e8c6a9ffcc36490be7298a00a2f83a5bd288d08d9676bbeff10b0) | `e26-26` | ✓ |
| 13:29:11 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796477350…](https://hashscan.io/testnet/transaction/1796477350.455888329) | `e26-350` | ✓ |
| 13:33:20 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796477599…](https://hashscan.io/testnet/transaction/1796477599.577197900) | `e27-18` | ✓ |
| 13:34:07 | spot.hbar-bold | sell | $0.13 | [0.0.11740598@1796477646…](https://hashscan.io/testnet/transaction/1796477646.022981104) | `e27-65` | ✓ |
| 13:38:32 | spot.hbar-desk | sell | $0.13 | [0.0.11734946@1796477911…](https://hashscan.io/testnet/transaction/1796477911.643345925) | `e27-257` | ✓ |
| 13:40:37 | buyer.hbar-bold | sell (conditional-order) | $0.13 | [0.0.11740600@1796478036…](https://hashscan.io/testnet/transaction/1796478036.035744171) | `e27-337` | ✓ |
| 13:43:37 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796478216…](https://hashscan.io/testnet/transaction/1796478216.683254104) | `e27-442` | ✓ |
| 13:44:36 | buyer.hbar-bold | sell (conditional-order) | $0.13 | [0.0.11740600@1796478276…](https://hashscan.io/testnet/transaction/1796478276.023169104) | `e28-4` | ✓ |
| 13:44:36 | buyer.hbar-desk | sell (conditional-order) | $0.13 | [0.0.11734949@1796478275…](https://hashscan.io/testnet/transaction/1796478275.615847104) | `e28-5` | ✓ |
| 14:29:14 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796480952…](https://hashscan.io/testnet/transaction/1796480952.899154818) | `e31-39` | ✓ |
| 14:37:10 | buyer.hbar-bold | buy (conditional-order) | $0.13 | [0.0.11740600@1796481428…](https://hashscan.io/testnet/transaction/1796481428.576866383) | `e31-50` | ✓ |
| 14:44:10 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796481849…](https://hashscan.io/testnet/transaction/1796481849.633248913) | `e31-64` | ✓ |
| 14:54:12 | spot.hbar-bold | sell | $0.13 | [0.0.11740598@1796482452…](https://hashscan.io/testnet/transaction/1796482452.007925104) | `e32-32` | ✓ |
| 14:54:15 | perps.hbar-bold | short | margin $4.12 | [0.0.11740599@1796482454…](https://hashscan.io/testnet/transaction/1796482454.299402335) | `e32-33` | ✓ |
| 15:04:08 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796483047…](https://hashscan.io/testnet/transaction/1796483047.333783376) | `e34-35` | ✓ |
| 15:04:08 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796483047…](https://hashscan.io/testnet/transaction/1796483047.073213941) | `e34-36` | ✓ |
| 15:04:12 | perps.hbar-bold | long | margin $17.42 | [0.0.11740599@1796483051…](https://hashscan.io/testnet/transaction/1796483051.053693706) | `e34-37` | ✓ |
| 15:12:02 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796483521…](https://hashscan.io/testnet/transaction/1796483521.484615104) | `e34-78` | ✓ |
| 15:19:11 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796483951…](https://hashscan.io/testnet/transaction/1796483951.193747452) | `e34-86` | ✓ |
| 15:32:07 | buyer.hbar-desk | sell (conditional-order) | $0.13 | [0.0.11734949@1796484725…](https://hashscan.io/testnet/transaction/1796484725.864932773) | `e35-16` | ✓ |
| 15:34:10 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796484850…](https://hashscan.io/testnet/transaction/1796484850.239671536) | `e35-25` | ✓ |
| 15:35:13 | perps.hbar-bold | short | margin $21.31 | [0.0.11740599@1796484912…](https://hashscan.io/testnet/transaction/1796484912.525088104) | `e35-31` | ✓ |
| 15:44:11 | buyer.hbar-bold | buy (conditional-order) | $0.13 | [0.0.11740600@1796485450…](https://hashscan.io/testnet/transaction/1796485450.662441104) | `e36-2` | ✓ |
| 15:49:11 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796485749…](https://hashscan.io/testnet/transaction/1796485749.837022104) | `e36-10` | ✓ |
| 15:49:12 | perps.hbar-bold | long | margin $26.35 | [0.0.11740599@1796485751…](https://hashscan.io/testnet/transaction/1796485751.699170646) | `e36-11` | ✓ |
| 15:59:09 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796486347…](https://hashscan.io/testnet/transaction/1796486347.735457118) | `e37-15` | ✓ |
| 16:09:10 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796486950…](https://hashscan.io/testnet/transaction/1796486950.049147418) | `e37-44` | ✓ |
| 16:29:09 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796488148…](https://hashscan.io/testnet/transaction/1796488148.696862246) | `e38-7` | ✓ |
| 16:39:09 | spot.hbar-desk | buy | $0.13 | [0.0.11734946@1796488748…](https://hashscan.io/testnet/transaction/1796488748.815800104) | `e39-42` | ✓ |
| 16:44:11 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796489050…](https://hashscan.io/testnet/transaction/1796489050.987692939) | `e40-7` | ✓ |
| 16:59:10 | spot.hbar-bold | buy | $0.13 | [0.0.11740598@1796489949…](https://hashscan.io/testnet/transaction/1796489949.176678104) | `e40-45` | ✓ |
| 17:04:08 | spot.hbar-bold | sell | $0.13 | [0.0.11740598@1796490248…](https://hashscan.io/testnet/transaction/1796490248.335882244) | `e41-7` | ✓ |
| 17:13:07 | spot.hbar-bold | sell | $0.13 | [0.0.11740598@1796490787…](https://hashscan.io/testnet/transaction/1796490787.195196646) | `e41-42` | ✓ |

### One proof worked through

Leaf `e23-1133` (epoch 23, entry 1133):

```json
{"agent":"perps.hbar-bold.hatchery.eth","kind":"action","data":{"action":"short","margin":3.01,"leverage":3.84,"out":"0.0.11740599@1796474942.314922905"},"ts":1796474946,"txId":"0.0.11740599@1796474942.314922905"}
```

leaf = keccak256(canonical JSON of that entry, keys sorted) = `0xd9cbf2b4c671ee3d01abe5607e2f2c84fd04aca900ebb6ca4309ad2068b0c339`

Hash the leaf with each sibling in turn (smaller hash first):

```
0x89dd8b5321c41f58ea757aac669eef5c95124dc22e471acd1c284d01cdd55e5b
0x8ba89c53f79513f48d5a029f405dfc2878e2c72c39cb1b34591d327c77fb249a
0xa706682298ae7cbe9267756ced332d664c3187adf1c65b6d45dd6e1f35b35fa7
0x8f4afea60e39c9ddf65d5c95973a6c6871c8994e5300b76b14609879f1b1f767
0x2f2bf336e84e7fbcd806faf1b5a188711c69e0e8f9462d568439dd6e5f655ffa
0xde80d8fa88186233e6f0849d2d00e5ebfe43d65462bbd4915f48baf9f5aea0e1
0xfd0e826079b3e908c40c7252908ff9232c1851a515a926090bd2228d45cfb27d
0x3fb12076a7a5dfbe9d83d0655d919953f8e4a9e2b1742f440f87af6a2ce7e087
0x8b7e3fca93ee82715ee216b2f798222fe7c4f62cd4be541ec72c2bded8497886
0x34661268feea3aee61d924dbc97dc9e7f24933e271871a439709dbdcecd7276f
0xb2c46003e0b248000239b3c57286e8880d9d00b97fb358c607c7e2a89c30e53f
```

→ `0x56a0c44b96ddaf45dce2cd18723709d770838400f47113cd5b08f965c75ba6a9`, the root posted on Hedera in [seal message #60](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718170/messages/60) (base64 `message` field).

## Check it yourself

```bash
cd engine
# balances at the two blocks (needs the trader list in data/tree.json; reads only public chain state)
npx tsx scripts/proof-snapshot.ts 2026-12-05T12:27:00Z 2026-12-05T17:17:29Z --desks hbar-desk,eth-desk,hbar-price,hbar-bold,eth-price
# rebuild every epoch's Merkle root from the journals here and compare with the seals on Hedera
ROOT_LOG_TOPIC=0.0.11718170 npx tsx scripts/proof-epochs.ts 22 42 ../docs/proofs/perf1/journal --from-ts 1796473620 --to-ts 1796491049
```

## Limits of this proof

- Testnet: the tokens are mocks the project deployed, and prices come from the project's oracle, which the keeper sets
  from real market prices. The proof shows what the agents did with this money, not a real-money result.
- The profit is small (+0.18 %) and within what a few lucky trades could explain. It is not evidence of an edge.
- The run's own FINAL line (5.02 h) is not used: it was taken while epoch 43 was moving money between traders and shows
  false swings (fixed since: reports now wait for the epoch). The last report between epochs is used instead.
- The per-epoch money moves come from the engine's log; their sum matches the report, and the transfers themselves are
  on chain, but this document does not match each one to its transaction.
