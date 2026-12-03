// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {LiquidityAmounts} from "@uniswap/v4-core/test/utils/LiquidityAmounts.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";

import {FleetRegistry} from "../src/FleetRegistry.sol";
import {FleetGuard} from "../src/FleetGuard.sol";
import {FleetRouter} from "../src/FleetRouter.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// forge script script/DeploySepolia.s.sol --rpc-url $SEPOLIA_RPC_URL --private-key $SEPOLIA_ROOT_KEY --broadcast
contract DeploySepolia is Script {
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    int24 constant ETH_TICK = 80040; // ~ln(3000)/ln(1.0001) rounded to a multiple of 60: 1 tETH = ~2991 tUSD
    int24 constant SPACING = 60;

    IPoolManager poolManager;
    IPositionManager positionManager;
    IPermit2 permit2;
    MockERC20 tUSD;
    MockERC20 tETH;
    FleetRegistry registry;
    FleetRouter router;
    FleetGuard hook;
    address me;

    function run() external {
        require(block.chainid == 11155111, "Sepolia only");
        poolManager = IPoolManager(AddressConstants.getPoolManagerAddress(block.chainid));
        positionManager = IPositionManager(AddressConstants.getPositionManagerAddress(block.chainid));
        permit2 = IPermit2(AddressConstants.getPermit2Address());

        vm.startBroadcast();
        me = msg.sender;
        _deployCore();
        PoolKey memory key = _createPool();
        vm.stopBroadcast();
        _writeConfig(key);
        console.log("hook", address(hook));
    }

    function _deployCore() internal {
        tUSD = new MockERC20("Hatchery USD", "tUSD");
        tETH = new MockERC20("Hatchery ETH", "tETH");
        tUSD.mint(me, 10_000_000 ether);
        tETH.mint(me, 10_000 ether);
        registry = new FleetRegistry(me);
        router = new FleetRouter(poolManager);

        // Mine a hook address whose low bits encode beforeSwap only
        bytes memory args = abi.encode(poolManager, registry, address(router));
        (address hookAddr, bytes32 salt) =
            HookMiner.find(CREATE2_DEPLOYER, uint160(Hooks.BEFORE_SWAP_FLAG), type(FleetGuard).creationCode, args);
        hook = new FleetGuard{salt: salt}(poolManager, registry, address(router));
        require(address(hook) == hookAddr, "hook address mismatch");
    }

    function _createPool() internal returns (PoolKey memory key) {
        bool ethIs0 = address(tETH) < address(tUSD);
        (address a0, address a1) = ethIs0 ? (address(tETH), address(tUSD)) : (address(tUSD), address(tETH));
        key = PoolKey(Currency.wrap(a0), Currency.wrap(a1), 3000, SPACING, IHooks(address(hook)));
        // price is token1 per token0: tUSD per tETH if ETH is token0, else its inverse
        int24 tick = ethIs0 ? ETH_TICK : -ETH_TICK;
        uint160 startPrice = TickMath.getSqrtPriceAtTick(tick);
        uint128 liquidity = _liquidity(startPrice, tick, ethIs0);

        tUSD.approve(address(permit2), type(uint256).max);
        tETH.approve(address(permit2), type(uint256).max);
        permit2.approve(address(tUSD), address(positionManager), type(uint160).max, type(uint48).max);
        permit2.approve(address(tETH), address(positionManager), type(uint160).max, type(uint48).max);

        bytes[] memory multi = new bytes[](2);
        multi[0] = abi.encodeWithSelector(positionManager.initializePool.selector, key, startPrice, bytes(""));
        multi[1] = abi.encodeWithSelector(
            positionManager.modifyLiquidities.selector, _mintData(key, tick, liquidity, ethIs0), block.timestamp + 3600
        );
        positionManager.multicall(multi);
    }

    function _liquidity(uint160 startPrice, int24 tick, bool ethIs0) internal pure returns (uint128) {
        (uint256 amt0, uint256 amt1) = ethIs0 ? (uint256(20 ether), uint256(60_000 ether)) : (uint256(60_000 ether), uint256(20 ether));
        return LiquidityAmounts.getLiquidityForAmounts(
            startPrice, TickMath.getSqrtPriceAtTick(tick - 100 * SPACING), TickMath.getSqrtPriceAtTick(tick + 100 * SPACING), amt0, amt1
        );
    }

    function _mintData(PoolKey memory key, int24 tick, uint128 liquidity, bool ethIs0) internal view returns (bytes memory) {
        bytes memory actions = abi.encodePacked(
            uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP), uint8(Actions.SWEEP)
        );
        uint256 maxA = ethIs0 ? 21 ether : 61_000 ether;
        uint256 maxB = ethIs0 ? 61_000 ether : 21 ether;
        bytes[] memory p = new bytes[](4);
        p[0] = abi.encode(key, tick - 100 * SPACING, tick + 100 * SPACING, uint256(liquidity), maxA, maxB, me, bytes(""));
        p[1] = abi.encode(key.currency0, key.currency1);
        p[2] = abi.encode(key.currency0, me);
        p[3] = abi.encode(key.currency1, me);
        return abi.encode(actions, p);
    }

    function _writeConfig(PoolKey memory key) internal {
        string memory o = "sepolia";
        vm.serializeAddress(o, "poolManager", address(poolManager));
        vm.serializeAddress(o, "tUSD", address(tUSD));
        vm.serializeAddress(o, "tETH", address(tETH));
        vm.serializeAddress(o, "registry", address(registry));
        vm.serializeAddress(o, "router", address(router));
        vm.serializeAddress(o, "hook", address(hook));
        vm.serializeAddress(o, "currency0", Currency.unwrap(key.currency0));
        vm.serializeAddress(o, "currency1", Currency.unwrap(key.currency1));
        vm.serializeUint(o, "fee", 3000);
        vm.serializeInt(o, "tickSpacing", int256(SPACING));
        string memory json = vm.serializeAddress(o, "owner", me);
        vm.writeJson(json, "../config/sepolia.json");
    }
}
