# FleetGuard on Uniswap v4 (Task 9): deployed and verified on Sepolia

Contracts: `contracts/src/{FleetRegistry,FleetGuard,FleetRouter}.sol`, tests `contracts/test/FleetGuard.t.sol` (8 pass: `forge test --match-contract FleetGuardTest`).
Deployed addresses: `config/sepolia.json` (hook 0x3948F4E597D5B0598d60bfdF1d712d010dB88080, router, registry, tUSD, tETH; pool tUSD/tETH, fee 0.3%, ~3000 tUSD per tETH).

How it works
- Hook flags: beforeSwap only (address mined with HookMiner, low bits 0x80).
- `sender` must be the FleetRouter; the router sets hookData = abi.encode(msg.sender), so an agent can't pose as another. The stock v4 router is rejected (NotFleetRouter).
- Registry (owned by the root key): active flag, maxPerSwap, maxPerDay per agent. Utility agents are never registered, so they can never swap.
- Exact-input only; per-day counter keyed by block.timestamp / 1 days.

Live check: `pnpm -C engine tsx scripts/smoke-fleet.ts` (fresh agent): swap within caps ok (1 tUSD -> 0.000333 tETH); 3 tUSD with cap 2 -> OverSwapCap; 2nd swap ok then 1 more -> OverDailyCap; after `deactivate` -> NotActive.
Engine side: `engine/src/evm/fleet.ts` implements FleetPort (addAgent registers + mints tUSD + gas ETH; deactivate) and the agent swap. spawn passes maxTrade -> maxPerSwap, limit -> maxPerDay for venue sepolia.

Gotchas
- Sepolia charges far more gas for contract creation than Foundry's local estimate (a 3.7 KB token creation needed ~6.2M gas; forge estimated ~0.9M and the tx ran out of gas). Deploy with `--gas-estimate-multiplier 1500 --slow`. Total cost was still under 0.0001 ETH at 0.001 gwei.
- The template's dependencies live in `contracts/lib` (copied without .git, gitignored). Before submission, either `forge install` them as submodules or document the setup in the README.
- MockERC20 has an open mint; testnet only.
