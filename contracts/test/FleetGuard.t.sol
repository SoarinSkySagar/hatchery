// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPoolManager, SwapParams} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {LiquidityAmounts} from "@uniswap/v4-core/test/utils/LiquidityAmounts.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {EasyPosm} from "./utils/libraries/EasyPosm.sol";
import {BaseTest} from "./utils/BaseTest.sol";
import {FleetRegistry} from "../src/FleetRegistry.sol";
import {FleetGuard} from "../src/FleetGuard.sol";
import {FleetRouter} from "../src/FleetRouter.sol";

contract FleetGuardTest is BaseTest {
    using EasyPosm for IPositionManager;

    Currency currency0;
    Currency currency1;
    PoolKey poolKey;
    FleetRegistry registry;
    FleetGuard hook;
    FleetRouter router;

    address agent = makeAddr("agent");
    address other = makeAddr("other");

    uint128 constant PER_SWAP = 1 ether;
    uint128 constant PER_DAY = 2.5 ether;

    event Allowed(address indexed agent, uint256 amountIn);

    function setUp() public {
        deployArtifactsAndLabel();
        (currency0, currency1) = deployCurrencyPair();

        registry = new FleetRegistry(address(this));
        router = new FleetRouter(poolManager);

        address flags = address(uint160(Hooks.BEFORE_SWAP_FLAG) ^ (0x4444 << 144));
        deployCodeTo("FleetGuard.sol:FleetGuard", abi.encode(poolManager, registry, address(router)), flags);
        hook = FleetGuard(flags);

        poolKey = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        poolManager.initialize(poolKey, Constants.SQRT_PRICE_1_1);

        int24 tickLower = TickMath.minUsableTick(poolKey.tickSpacing);
        int24 tickUpper = TickMath.maxUsableTick(poolKey.tickSpacing);
        uint128 liquidityAmount = 100e18;
        (uint256 a0, uint256 a1) = LiquidityAmounts.getAmountsForLiquidity(
            Constants.SQRT_PRICE_1_1, TickMath.getSqrtPriceAtTick(tickLower), TickMath.getSqrtPriceAtTick(tickUpper), liquidityAmount
        );
        positionManager.mint(poolKey, tickLower, tickUpper, liquidityAmount, a0 + 1, a1 + 1, address(this), block.timestamp, Constants.ZERO_BYTES);

        registry.setAgent(agent, true, PER_SWAP, PER_DAY);
        address[2] memory who = [agent, other];
        for (uint256 i = 0; i < 2; i++) {
            MockERC20(Currency.unwrap(currency0)).transfer(who[i], 100 ether);
            vm.prank(who[i]);
            MockERC20(Currency.unwrap(currency0)).approve(address(router), type(uint256).max);
        }
    }

    /// The PoolManager wraps hook reverts; this builds the exact wrapped error.
    function _wrapped(bytes memory inner) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector, address(hook), IHooks.beforeSwap.selector, inner, abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );
    }

    function _swap(address who, uint128 amountIn) internal returns (uint256) {
        vm.prank(who);
        return router.swapExactIn(poolKey, true, amountIn, 0);
    }

    function test_allowsActiveAgentWithinCaps() public {
        vm.expectEmit(true, false, false, true, address(hook));
        emit Allowed(agent, 0.5 ether);
        uint256 out = _swap(agent, 0.5 ether);
        assertGt(out, 0);
        assertEq(MockERC20(Currency.unwrap(currency1)).balanceOf(agent), out);
    }

    function test_revertsUnregisteredAgent() public {
        vm.expectRevert(_wrapped(abi.encodeWithSelector(FleetGuard.NotActive.selector, other)));
        _swap(other, 0.1 ether);
    }

    function test_revertsInactiveAgent() public {
        registry.setAgent(agent, false, PER_SWAP, PER_DAY);
        vm.expectRevert(_wrapped(abi.encodeWithSelector(FleetGuard.NotActive.selector, agent)));
        _swap(agent, 0.1 ether);
    }

    function test_revertsOverPerSwapCap() public {
        vm.expectRevert(_wrapped(abi.encodeWithSelector(FleetGuard.OverSwapCap.selector, 1.5 ether)));
        _swap(agent, 1.5 ether);
    }

    function test_revertsOverDailyCap_thenAllowsNextDay() public {
        _swap(agent, 1 ether);
        _swap(agent, 1 ether);
        vm.expectRevert(_wrapped(abi.encodeWithSelector(FleetGuard.OverDailyCap.selector, 3 ether)));
        _swap(agent, 1 ether);
        vm.warp(block.timestamp + 1 days);
        _swap(agent, 1 ether); // a new day resets the counter
    }

    function test_revertsWhenNotFleetRouter() public {
        // The stock v4 router is not the fleet router, and its hookData cannot name an agent for it.
        vm.expectRevert(_wrapped(abi.encodeWithSelector(FleetGuard.NotFleetRouter.selector)));
        swapRouter.swapExactTokensForTokens({
            amountIn: 0.1 ether,
            amountOutMin: 0,
            zeroForOne: true,
            poolKey: poolKey,
            hookData: abi.encode(agent), // spoofed identity
            receiver: address(this),
            deadline: block.timestamp + 1
        });
    }

    function test_revertsExactOutput() public {
        vm.prank(address(poolManager));
        vm.expectRevert(FleetGuard.ExactOutputNotAllowed.selector);
        hook.beforeSwap(address(router), poolKey, SwapParams(true, 1 ether, TickMath.MIN_SQRT_PRICE + 1), abi.encode(agent));
    }

    function test_onlyOwnerCanSetAgent() public {
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, other));
        registry.setAgent(other, true, PER_SWAP, PER_DAY);
    }
}
