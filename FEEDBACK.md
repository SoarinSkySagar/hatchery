# Feedback on the Uniswap v4 developer experience

Project: Hatchery (ETHGlobal Agentic Markets). We wrote a v4 hook, `FleetGuard`, that lets only registered AI agents swap, each within a per-swap and a per-day cap, and a router that tells the hook who is calling. This is what we hit while doing it.

## What we built on Uniswap

- Hook: [`contracts/src/FleetGuard.sol`](contracts/src/FleetGuard.sol) (`beforeSwap` only). Lines 54 to 76 hold the rule: the caller must be our router, the agent comes from `hookData`, the agent must be active in `FleetRegistry`, swaps must be exact-input, then the per-swap and per-day caps.
- Router: [`contracts/src/FleetRouter.sol`](contracts/src/FleetRouter.sol). It encodes `msg.sender` into `hookData` itself, so one agent cannot pose as another.
- Registry: [`contracts/src/FleetRegistry.sol`](contracts/src/FleetRegistry.sol).
- Tests: [`contracts/test/FleetGuard.t.sol`](contracts/test/FleetGuard.t.sol) (8 tests, including a stock v4 router being refused).
- Deploy scripts: [`contracts/script/DeploySepolia.s.sol`](contracts/script/DeploySepolia.s.sol), [`contracts/script/CreateMirrorPool.s.sol`](contracts/script/CreateMirrorPool.s.sol). Deployed addresses are in [`config/sepolia.json`](config/sepolia.json).
- Engine side: [`engine/src/evm/fleet.ts`](engine/src/evm/fleet.ts), [`engine/src/market/keeper.ts`](engine/src/market/keeper.ts) (keeps a full-range pool on the real ETH price), and the spot trader in [`engine/src/traders/spot.ts`](engine/src/traders/spot.ts).

## What worked well

- The `uniswap-hooks` base contracts and the v4 template made a hook with a mined address fairly quick to start. `HookMiner` and `deployCodeTo` in tests are easy to use.
- `PoolManager` wraps a hook's revert in `WrappedError`, which is precise: our tests can assert the exact inner custom error.
- Reading pool state with `extsload` works well for an off-chain keeper (we compute price and virtual reserves from `slot0` and `liquidity`).

## Where we lost time

1. **The template's dependencies do not install cleanly without git.** The template's nested submodules (`v4-periphery`, `v4-core`'s `solmate` and `openzeppelin-contracts`) were empty after a shallow `--recurse-submodules` clone, and the build failed with "file not found" imports. We had to initialise the nested submodules by hand. A single documented command (or vendored release tarball) that always produces a buildable `lib/` would save an hour.
2. **Remappings point three levels deep** (`lib/uniswap-hooks/lib/v4-core/...`), which makes it easy to import two copies of the same library. One flat set of remappings would help.
3. **Sepolia gas estimation.** Foundry's local estimate for creating contracts was about 7x too low against the live Sepolia node, so the first deployments ran out of gas with no clear message (`Transaction Failure`). We needed `--gas-estimate-multiplier 1500`. A note in the deployment docs for testnets would help.
4. **Stack too deep in deploy scripts.** A script that mines a hook, deploys tokens, initialises a pool and mints a position in one function does not compile without `via_ir`; the template scripts hide this by being split across files. A single "create pool and add liquidity with a hook" example script that compiles without `via_ir` would be useful.
5. **Initial price is easy to get wrong.** `sqrtPriceX96` depends on token order (which token has the lower address). We computed the tick from `ln(price)` and had to flip its sign depending on order. A helper `sqrtPriceFromPrice(price, token0IsBase)` in `v4-core` test utils or periphery would remove a class of mistakes.
6. **Full-range liquidity with a custom tick spacing.** With tick spacing 60 our first pool had liquidity only between roughly $1.6k and $5k per ETH, so it could not follow the real price once it moved. We recreated it full-range at spacing 200. A warning in docs that a bounded range turns into a hard price floor and ceiling for a keeper-driven pool would have saved a day.

## Hook ideas we would like to see supported

- A way to read an agent's identity that is not user-supplied `hookData`. We solved it by trusting only one router, but a standard "authorised caller" extension would let several routers coexist safely.
- A cap helper library (per-address per-day counters) so hooks like ours do not each reimplement the same storage.

## Documentation

The v4 docs are good for the core flow. What was hardest to find: the exact `PositionManager` action encoding for `MINT_POSITION` + `SETTLE_PAIR` + `SWEEP`, which we copied from the template script, and the permit2 approval step that is needed before minting. A short "add liquidity from a script" page would help newcomers.
