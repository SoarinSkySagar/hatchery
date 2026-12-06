# Uniswap track

The track asks that the README clearly points to the relevant contracts and lines of code so the integration can be
verified. Everything below links to the exact lines on GitHub.

## Where to verify the integration

Every AI trader on the ETH desk swaps on a **Uniswap v4 pool guarded by our own hook, `FleetGuard`**. The hook, not the
agent's prompt, decides whether a swap may happen: only registered, active agents, only through our router, only
exact-input, within a per-swap cap and a per-day cap. Deployed on Ethereum Sepolia.

### The rule (read this first)

[`contracts/src/FleetGuard.sol` lines 54–76](contracts/src/FleetGuard.sol#L54-L76), the hook's `_beforeSwap`:

| Line | Check | Reverts with |
|---|---|---|
| [59](contracts/src/FleetGuard.sol#L59) | the swap must come through `FleetRouter` (the stock v4 router is refused) | `NotFleetRouter` |
| [60](contracts/src/FleetGuard.sol#L60) | the agent is read from `hookData`, which only our router writes | |
| [62–63](contracts/src/FleetGuard.sol#L62-L63) | the agent must be active in `FleetRegistry` | `NotActive(agent)` |
| [64](contracts/src/FleetGuard.sol#L64) | exact-input swaps only | `ExactOutputNotAllowed` |
| [66–67](contracts/src/FleetGuard.sol#L66-L67) | amount in ≤ the agent's per-swap cap | `OverSwapCap` |
| [69–72](contracts/src/FleetGuard.sol#L69-L72) | today's total ≤ the agent's per-day cap (UTC day), then recorded | `OverDailyCap` |

### The contracts

| File | What to look at |
|---|---|
| [`FleetGuard.sol`](contracts/src/FleetGuard.sol) | Hook permissions: `beforeSwap` only ([L35–L51](contracts/src/FleetGuard.sol#L35-L51)); custom errors ([L22–L26](contracts/src/FleetGuard.sol#L22-L26)); the rule ([L54–L76](contracts/src/FleetGuard.sol#L54-L76)). Address mined with `HookMiner` so its low bits encode `beforeSwap` |
| [`FleetRouter.sol`](contracts/src/FleetRouter.sol) | `swapExactIn` ([L26](contracts/src/FleetRouter.sol#L26)) pulls the input and calls `poolManager.unlock` with **its own `msg.sender`** ([L32](contracts/src/FleetRouter.sol#L32)), which it passes to the swap as the hook's `hookData` ([L48](contracts/src/FleetRouter.sol#L48)), so one agent cannot pose as another; `unlockCallback` accepts only the PoolManager ([L36–L37](contracts/src/FleetRouter.sol#L36-L37)) |
| [`FleetRegistry.sol`](contracts/src/FleetRegistry.sol) | Per-agent `active`, `maxPerSwap`, `maxPerDay` ([L11–L12](contracts/src/FleetRegistry.sol#L11-L12)), set only by the platform ([`setAgent`, L21](contracts/src/FleetRegistry.sol#L21)) |
| [`script/DeploySepolia.s.sol`](contracts/script/DeploySepolia.s.sol), [`script/CreateMirrorPool.s.sol`](contracts/script/CreateMirrorPool.s.sol) | Mining and deploying the hook, the tokens, and the full-range tETH/tUSD pool |

### The tests

[`contracts/test/FleetGuard.t.sol`](contracts/test/FleetGuard.t.sol), 8 tests (`cd contracts && forge test --match-contract FleetGuardTest`):
[within caps passes](contracts/test/FleetGuard.t.sol#L84),
[unregistered agent](contracts/test/FleetGuard.t.sol#L92),
[inactive agent](contracts/test/FleetGuard.t.sol#L97),
[over the per-swap cap](contracts/test/FleetGuard.t.sol#L103),
[over the daily cap, then allowed the next day](contracts/test/FleetGuard.t.sol#L108),
[stock router refused](contracts/test/FleetGuard.t.sol#L117),
[exact-output refused](contracts/test/FleetGuard.t.sol#L131),
[only the owner sets agents](contracts/test/FleetGuard.t.sol#L137).

### Where the agents use it (engine)

| File | What it does |
|---|---|
| [`engine/src/tree/spawnV2.ts` L165–L171](engine/src/tree/spawnV2.ts#L165-L171) | Every new trader is registered with its caps when its desk starts |
| [`engine/src/evm/fleet.ts`](engine/src/evm/fleet.ts) | `setAgent` on the registry ([L33](engine/src/evm/fleet.ts#L33)), `deactivate` ([L46](engine/src/evm/fleet.ts#L46)), and the agent's own swap through `FleetRouter.swapExactIn`, signed with the agent's key ([L63–L70](engine/src/evm/fleet.ts#L63-L70)) |
| [`engine/src/evm/venues.ts` L425–L431](engine/src/evm/venues.ts#L425-L431) | The ETH desk's spot trader buys and sells through the router; caps are rewritten each epoch as allowances change |
| [`engine/src/agents/root.ts` L62](engine/src/agents/root.ts#L62) | The root updates a trader's caps |
| [`engine/src/evm/poolState.ts` L13](engine/src/evm/poolState.ts#L13) | Reads the pool's price and liquidity with `extsload` on the PoolManager |
| [`engine/src/market/live.ts` L35–L47](engine/src/market/live.ts#L35-L47) | The keeper trades the pool back to the real ETH price every few minutes, so the pool follows the market |

### Deployed on Sepolia

Addresses from [`config/sepolia.json`](config/sepolia.json):

| | Address |
|---|---|
| FleetGuard hook | [0x3948F4E597D5B0598d60bfdF1d712d010dB88080](https://sepolia.etherscan.io/address/0x3948F4E597D5B0598d60bfdF1d712d010dB88080) |
| FleetRouter | [0xdFa92DA57dd608142F150781A5C706DFeb526DF9](https://sepolia.etherscan.io/address/0xdFa92DA57dd608142F150781A5C706DFeb526DF9) |
| FleetRegistry | [0x994b50e36F343faBCdf92567c1Dc9F097D58AE24](https://sepolia.etherscan.io/address/0x994b50e36F343faBCdf92567c1Dc9F097D58AE24) |
| PoolManager (Uniswap v4, Sepolia) | [0xE03A1074c86CFeDd5C142C4F04F1a1536e203543](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543) |
| Pool | tUSD [0x6062…9F0E](https://sepolia.etherscan.io/address/0x60620890C211EA4dE6c926b2b812746ee9449F0E) / tETH [0xb530…2772](https://sepolia.etherscan.io/address/0xb5301f46d5403201d445DEeFbD0F83fA1Cd62772), fee 0.30 %, tick spacing 10, full range, hooks = FleetGuard |

### See it on chain

An agent's swap through the hook, for example
[`spot.eth-desk` selling $33.23 on 5 Dec](https://sepolia.etherscan.io/tx/0x8cbfb96bb93704d635efccccceb7589c1fd2019725f525e3d4f6301f970a41db)
(every Sepolia trade of the perf1 run is listed with its Merkle proof in [proof.md §4](proof.md#4-every-trade-with-its-proof)).
The hook also refused trades live: 216 oversized sells in perf1 reverted inside the hook, and nothing moved.

### Developer feedback

What we hit while building FleetGuard, and what would help: [FEEDBACK.md](FEEDBACK.md).
