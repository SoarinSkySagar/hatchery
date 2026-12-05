// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {LiquidityAmounts} from "@uniswap/v4-core/test/utils/LiquidityAmounts.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";
import {FleetRegistry} from "../src/FleetRegistry.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// A full-range tUSD/tETH pool on the FleetGuard hook, started at the real price, so the mirror keeper can move it
/// anywhere (pure x*y=k). INIT_TICK = round(ln(price token1/token0) / ln(1.0001)) to a multiple of 200.
contract CreateMirrorPool is Script {
    // fee tier and spacing from the environment (default: the realistic 0.30 % / 60)
    int24 SPACING;
    uint24 FEE;

    PoolKey key;
    IPositionManager pm;
    IPermit2 permit2;
    address me;

    function run() external {
        SPACING = int24(vm.envOr("TICK_SPACING", int256(60)));
        FEE = uint24(vm.envOr("FEE", uint256(3000)));
        string memory cfg = vm.readFile("../config/sepolia.json");
        key = PoolKey(
            Currency.wrap(vm.parseJsonAddress(cfg, ".currency0")),
            Currency.wrap(vm.parseJsonAddress(cfg, ".currency1")),
            FEE, SPACING, IHooks(vm.parseJsonAddress(cfg, ".hook"))
        );
        FleetRegistry registry = FleetRegistry(vm.parseJsonAddress(cfg, ".registry"));
        pm = IPositionManager(AddressConstants.getPositionManagerAddress(block.chainid));
        permit2 = IPermit2(AddressConstants.getPermit2Address());
        vm.startBroadcast();
        me = msg.sender;
        if (vm.envOr("SKIP_APPROVE", false)) {
            // resuming: tokens are minted and approved to permit2; only the token1 permit2 approval is left
            permit2.approve(Currency.unwrap(key.currency1), address(pm), type(uint160).max, type(uint48).max);
        } else {
            _approve(vm.envUint("AMOUNT0"), vm.envUint("AMOUNT1"));
        }
        _mint(int24(vm.envInt("INIT_TICK")), vm.envUint("AMOUNT0"), vm.envUint("AMOUNT1"));
        registry.setAgent(me, true, type(uint128).max, type(uint128).max); // the keeper
        vm.stopBroadcast();
    }

    function _approve(uint256 amt0, uint256 amt1) internal {
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        MockERC20(c0).mint(me, amt0 + 1 ether);
        MockERC20(c1).mint(me, amt1 + 1 ether);
        MockERC20(c0).approve(address(permit2), type(uint256).max);
        MockERC20(c1).approve(address(permit2), type(uint256).max);
        permit2.approve(c0, address(pm), type(uint160).max, type(uint48).max);
        permit2.approve(c1, address(pm), type(uint160).max, type(uint48).max);
    }

    function _mint(int24 tick, uint256 amt0, uint256 amt1) internal {
        uint160 start = TickMath.getSqrtPriceAtTick(tick);
        int24 lo = TickMath.minUsableTick(SPACING);
        int24 hi = TickMath.maxUsableTick(SPACING);
        uint128 liq = LiquidityAmounts.getLiquidityForAmounts(start, TickMath.getSqrtPriceAtTick(lo), TickMath.getSqrtPriceAtTick(hi), amt0, amt1);
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP), uint8(Actions.SWEEP));
        bytes[] memory p = new bytes[](4);
        p[0] = abi.encode(key, lo, hi, uint256(liq), amt0 + 1 ether, amt1 + 1 ether, me, bytes(""));
        p[1] = abi.encode(key.currency0, key.currency1);
        p[2] = abi.encode(key.currency0, me);
        p[3] = abi.encode(key.currency1, me);
        bytes[] memory multi = new bytes[](2);
        multi[0] = abi.encodeWithSelector(pm.initializePool.selector, key, start, bytes(""));
        multi[1] = abi.encodeWithSelector(pm.modifyLiquidities.selector, abi.encode(actions, p), block.timestamp + 3600);
        pm.multicall(multi);
        console.log("liquidity", liq);
    }
}
