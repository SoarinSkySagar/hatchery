// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager, SwapParams} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";

/// @notice The only router FleetGuard accepts. Pulls the input from the caller and tells the hook who the
/// caller is via hookData = abi.encode(msg.sender). ERC-20 pairs only, exact-input only.
contract FleetRouter is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    error OnlyPoolManager();
    error TooLittleReceived(uint256 amountOut, uint256 minOut);

    constructor(IPoolManager _poolManager) {
        poolManager = _poolManager;
    }

    function swapExactIn(PoolKey calldata key, bool zeroForOne, uint128 amountIn, uint128 minOut)
        external
        returns (uint256 amountOut)
    {
        Currency input = zeroForOne ? key.currency0 : key.currency1;
        require(IERC20Minimal(Currency.unwrap(input)).transferFrom(msg.sender, address(this), amountIn), "pull failed");
        bytes memory res = poolManager.unlock(abi.encode(msg.sender, key, zeroForOne, amountIn, minOut));
        amountOut = abi.decode(res, (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (address user, PoolKey memory key, bool zeroForOne, uint128 amountIn, uint128 minOut) =
            abi.decode(data, (address, PoolKey, bool, uint128, uint128));

        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(uint256(amountIn)),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            abi.encode(user)
        );

        Currency input = zeroForOne ? key.currency0 : key.currency1;
        Currency output = zeroForOne ? key.currency1 : key.currency0;
        int128 outDelta = zeroForOne ? delta.amount1() : delta.amount0();
        uint256 amountOut = outDelta > 0 ? uint256(uint128(outDelta)) : 0;
        if (amountOut < minOut) revert TooLittleReceived(amountOut, minOut);

        poolManager.sync(input);
        require(IERC20Minimal(Currency.unwrap(input)).transfer(address(poolManager), amountIn), "settle failed");
        poolManager.settle();
        poolManager.take(output, user, amountOut);
        return abi.encode(amountOut);
    }
}
