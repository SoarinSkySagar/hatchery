// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {FleetRegistry} from "../src/FleetRegistry.sol";
import {MirrorOracle} from "../src/MirrorOracle.sol";
import {HatchAMM} from "../src/HatchAMM.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract HatchAMMTest is Test {
    FleetRegistry registry;
    MirrorOracle oracle;
    HatchAMM amm;
    MockERC20 usd;
    address agent = makeAddr("agent");
    address stranger = makeAddr("stranger");
    bytes32 constant HBAR = keccak256("HBAR");
    uint256 constant ONE_HBAR = 1e8; // Hedera: msg.value is in tinybars

    function setUp() public {
        registry = new FleetRegistry(address(this));
        oracle = new MirrorOracle(address(this));
        usd = new MockERC20("Hatchery USD", "tUSD");
        amm = new HatchAMM(registry, usd, oracle, 8);
        oracle.set(HBAR, 0.05e8); // $0.05 per HBAR
        usd.mint(address(this), 1_000_000 ether);
        usd.approve(address(amm), type(uint256).max);
        vm.deal(address(this), 1_000_000 * ONE_HBAR);
        amm.addLiquidity{value: 100_000 * ONE_HBAR}(5_000 ether); // 100k HBAR : 5k USD = $0.05
        registry.setAgent(agent, true, 10 ether, 25 ether); // caps in USD (1e18)
        vm.deal(agent, 10_000 * ONE_HBAR);
        usd.mint(agent, 100 ether);
        vm.prank(agent);
        usd.approve(address(amm), type(uint256).max);
    }

    function test_hbarIsTinybars() public view {
        assertEq(amm.usdValueOfHbar(ONE_HBAR), 0.05 ether);
        assertApproxEqRel(amm.spotPrice1e8(), 0.05e8, 1e15);
    }

    function test_swapWithinCaps() public {
        vm.prank(agent);
        uint256 out = amm.swapHbarForUsd{value: 100 * ONE_HBAR}(0); // $5 of HBAR
        assertApproxEqRel(out, 4.98 ether, 5e15);
        assertEq(usd.balanceOf(agent), 100 ether + out);
        vm.prank(agent);
        uint256 hbarOut = amm.swapUsdForHbar(5 ether, 0);
        assertGt(hbarOut, 98 * ONE_HBAR);
    }

    function test_revertsUnregistered() public {
        vm.deal(stranger, 100 * ONE_HBAR);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(HatchAMM.NotActive.selector, stranger));
        amm.swapHbarForUsd{value: 10 * ONE_HBAR}(0);
    }

    function test_revertsOverCaps() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(HatchAMM.OverSwapCap.selector, 15 ether));
        amm.swapUsdForHbar(15 ether, 0);
        vm.startPrank(agent);
        amm.swapUsdForHbar(10 ether, 0);
        amm.swapUsdForHbar(10 ether, 0);
        vm.expectRevert(abi.encodeWithSelector(HatchAMM.OverDailyCap.selector, 30 ether));
        amm.swapUsdForHbar(10 ether, 0);
        vm.stopPrank();
    }

    function test_revertsOnSlippage() public {
        vm.prank(agent);
        vm.expectRevert(HatchAMM.Slippage.selector);
        amm.swapUsdForHbar(5 ether, 1_000 * ONE_HBAR);
    }
}
