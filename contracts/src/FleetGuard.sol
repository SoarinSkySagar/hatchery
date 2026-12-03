// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager, SwapParams} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";

import {FleetRegistry} from "./FleetRegistry.sol";

/// @notice Uniswap v4 hook that lets only registered, active agents swap, through the fleet router,
/// within a per-swap cap and a per-day cap. The agent identity comes from hookData, which only the
/// router writes (it encodes its own msg.sender), so one agent cannot pose as another.
contract FleetGuard is BaseHook {
    FleetRegistry public immutable registry;
    address public immutable router;

    /// agent => day number => cumulative input
    mapping(address => mapping(uint256 => uint256)) public spent;

    error NotFleetRouter();
    error NotActive(address agent);
    error ExactOutputNotAllowed();
    error OverSwapCap(uint256 amountIn);
    error OverDailyCap(uint256 total);

    event Allowed(address indexed agent, uint256 amountIn);

    constructor(IPoolManager _poolManager, FleetRegistry _registry, address _router) BaseHook(_poolManager) {
        registry = _registry;
        router = _router;
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: false,
            afterInitialize: false,
            beforeAddLiquidity: false,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: false,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    function _beforeSwap(address sender, PoolKey calldata, SwapParams calldata params, bytes calldata hookData)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (sender != router) revert NotFleetRouter();
        address agent = abi.decode(hookData, (address));

        (bool active, uint128 maxPerSwap, uint128 maxPerDay) = registry.agents(agent);
        if (!active) revert NotActive(agent);
        if (params.amountSpecified >= 0) revert ExactOutputNotAllowed();

        uint256 amountIn = uint256(-params.amountSpecified);
        if (amountIn > maxPerSwap) revert OverSwapCap(amountIn);

        uint256 day = block.timestamp / 1 days;
        uint256 total = spent[agent][day] + amountIn;
        if (total > maxPerDay) revert OverDailyCap(total);
        spent[agent][day] = total;

        emit Allowed(agent, amountIn);
        return (BaseHook.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }
}
