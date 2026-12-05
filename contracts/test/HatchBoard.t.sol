// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {FleetRegistry} from "../src/FleetRegistry.sol";
import {HatchBoard} from "../src/HatchBoard.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract HatchBoardTest is Test {
    FleetRegistry registry;
    HatchBoard board;
    MockERC20 usd;
    MockERC20 tok;
    address maker = makeAddr("maker");
    address taker = makeAddr("taker");
    address agent = makeAddr("agent");

    function setUp() public {
        vm.warp(1_000_000);
        registry = new FleetRegistry(address(this));
        usd = new MockERC20("tUSD", "tUSD");
        tok = new MockERC20("tETH", "tETH");
        board = new HatchBoard(registry, address(usd));
        for (uint256 i; i < 3; i++) {
            address a = i == 0 ? maker : i == 1 ? taker : agent;
            usd.mint(a, 10_000 ether);
            tok.mint(a, 100 ether);
            vm.startPrank(a);
            usd.approve(address(board), type(uint256).max);
            tok.approve(address(board), type(uint256).max);
            vm.stopPrank();
        }
    }

    // price = buy tokens per sell token, 1e18. Maker sells 2 tETH for 3000 tUSD each.
    function _post() internal returns (uint256 id) {
        vm.prank(maker);
        id = board.post(address(tok), address(usd), 2 ether, 3000 ether, uint64(block.timestamp + 1 days));
    }

    function test_postAndFill() public {
        uint256 id = _post();
        assertEq(tok.balanceOf(address(board)), 2 ether); // escrowed
        vm.prank(taker);
        board.fill(id, 6000 ether); // pays the whole ask
        assertEq(tok.balanceOf(taker), 102 ether);
        assertEq(usd.balanceOf(maker), 16_000 ether);
        (, , , uint256 remaining,,,) = board.orders(id);
        assertEq(remaining, 0);
    }

    function test_partialFill() public {
        uint256 id = _post();
        vm.prank(taker);
        board.fill(id, 1500 ether); // half a tETH
        (, , , uint256 remaining,,,) = board.orders(id);
        assertEq(remaining, 1.5 ether);
        assertEq(tok.balanceOf(taker), 100.5 ether);
    }

    function test_expiredCannotFill() public {
        uint256 id = _post();
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(taker);
        vm.expectRevert(HatchBoard.Expired.selector);
        board.fill(id, 100 ether);
    }

    function test_onlyMakerCancels() public {
        uint256 id = _post();
        vm.prank(taker);
        vm.expectRevert(HatchBoard.NotMaker.selector);
        board.cancel(id);
        vm.prank(maker);
        board.cancel(id);
        assertEq(tok.balanceOf(maker), 100 ether); // escrow returned
    }

    function test_cannotOverfill() public {
        uint256 id = _post();
        vm.prank(taker);
        vm.expectRevert(HatchBoard.TooMuch.selector);
        board.fill(id, 7000 ether);
    }

    function test_outsidersMayPostAndFill() public {
        // maker and taker are not in the registry at all
        uint256 id = _post();
        vm.prank(taker);
        board.fill(id, 3000 ether);
        assertEq(tok.balanceOf(taker), 101 ether);
    }

    function test_registeredAgentsAreCappedOnTheUsdSide() public {
        registry.setAgent(agent, true, 1000 ether, 1500 ether); // per swap 1000, per day 1500 (tUSD)
        uint256 id = _post();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(HatchBoard.OverSwapCap.selector, 1500 ether));
        board.fill(id, 1500 ether);
        vm.startPrank(agent);
        board.fill(id, 1000 ether);
        vm.expectRevert(abi.encodeWithSelector(HatchBoard.OverDailyCap.selector, 2000 ether));
        board.fill(id, 1000 ether);
        vm.stopPrank();
    }

    function test_inactiveAgentsAreStillJustOutsiders_butCappedAgentsCannotTradeNonUsdPairs() public {
        registry.setAgent(agent, true, 1000 ether, 1500 ether);
        MockERC20 other = new MockERC20("x", "x");
        other.mint(agent, 10 ether);
        vm.startPrank(agent);
        other.approve(address(board), type(uint256).max);
        vm.expectRevert(HatchBoard.NotUsdPair.selector);
        board.post(address(tok), address(other), 1 ether, 1 ether, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_agentPostCountsItsUsdSide() public {
        registry.setAgent(agent, true, 1000 ether, 1500 ether);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(HatchBoard.OverSwapCap.selector, 1200 ether));
        board.post(address(usd), address(tok), 1200 ether, 1 ether, uint64(block.timestamp + 1 days)); // escrows 1200 tUSD
    }
}
