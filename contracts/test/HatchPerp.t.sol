// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {FleetRegistry} from "../src/FleetRegistry.sol";
import {MirrorOracle} from "../src/MirrorOracle.sol";
import {HatchPerp} from "../src/HatchPerp.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract HatchPerpTest is Test {
    FleetRegistry registry;
    MirrorOracle oracle;
    HatchPerp perp;
    MockERC20 usd;
    address agent = makeAddr("agent");
    address stranger = makeAddr("stranger");
    bytes32 constant ETH = keccak256("ETH");

    function setUp() public {
        vm.warp(1_000_000);
        registry = new FleetRegistry(address(this));
        oracle = new MirrorOracle(address(this));
        usd = new MockERC20("Hatchery USD", "tUSD");
        perp = new HatchPerp(registry, usd, oracle, 900);
        oracle.set(ETH, 3000e8);
        usd.mint(address(perp), 100_000 ether); // the vault that pays winners
        registry.setAgent(agent, true, 100 ether, 500 ether);
        usd.mint(agent, 1_000 ether);
        vm.prank(agent);
        usd.approve(address(perp), type(uint256).max);
    }

    function _open(bool isLong, uint256 margin, uint256 levX100) internal {
        vm.prank(agent);
        perp.open(ETH, isLong, margin, levX100);
    }

    function test_longProfitsWhenPriceRises() public {
        _open(true, 100 ether, 300); // $300 long
        oracle.set(ETH, 3300e8); // +10%
        assertEq(perp.equityOf(agent, ETH), 130 ether);
    }

    function test_shortProfitsWhenPriceFalls() public {
        _open(false, 100 ether, 200); // $200 short
        oracle.set(ETH, 2700e8); // -10%
        assertEq(perp.equityOf(agent, ETH), 120 ether);
    }

    function test_closeReturnsMarginPlusPnl() public {
        _open(true, 100 ether, 300);
        oracle.set(ETH, 3300e8);
        vm.prank(agent);
        perp.close(ETH);
        assertEq(usd.balanceOf(agent), 900 ether + 130 ether);
        (, uint256 margin,,) = perp.positionOf(agent, ETH);
        assertEq(margin, 0);
    }

    function test_revertsOverLeverage() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(HatchPerp.OverLeverage.selector, 500, 300));
        perp.open(ETH, true, 10 ether, 500);
    }

    function test_revertsOverMarginCap() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(HatchPerp.OverSwapCap.selector, 150 ether));
        perp.open(ETH, true, 150 ether, 100);
    }

    function test_revertsOnStalePrice() public {
        vm.warp(block.timestamp + 901);
        vm.prank(agent);
        vm.expectRevert(HatchPerp.StalePrice.selector);
        perp.open(ETH, true, 10 ether, 100);
    }

    function test_liquidateBelowMaintenance() public {
        _open(true, 100 ether, 300); // size 300
        oracle.set(ETH, 2100e8); // -30% → pnl -90, equity 10 < 5% of 300 = 15
        vm.prank(stranger);
        perp.liquidate(agent, ETH);
        (, uint256 margin,,) = perp.positionOf(agent, ETH);
        assertEq(margin, 0);
    }

    function test_cannotLiquidateHealthy() public {
        _open(true, 100 ether, 300);
        vm.expectRevert(HatchPerp.Healthy.selector);
        perp.liquidate(agent, ETH);
    }

    function test_revertsUnregistered() public {
        usd.mint(stranger, 10 ether);
        vm.startPrank(stranger);
        usd.approve(address(perp), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(HatchPerp.NotActive.selector, stranger));
        perp.open(ETH, true, 10 ether, 100);
        vm.stopPrank();
    }

    function test_onePositionPerAsset() public {
        _open(true, 10 ether, 100);
        vm.prank(agent);
        vm.expectRevert(HatchPerp.PositionOpen.selector);
        perp.open(ETH, false, 10 ether, 100);
    }

    function test_maxLeverageIsSetPerAgent() public {
        perp.setMaxLeverage(agent, 500);
        _open(true, 10 ether, 500);
        (, , uint256 size,) = perp.positionOf(agent, ETH);
        assertEq(size, 50 ether);
    }
}
