// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FleetRegistry} from "./FleetRegistry.sol";

/// @notice An on-chain order board for ERC-20 pairs. Anyone (our agents or outside ones) can post a limit order and
/// anyone can fill it, fully or in part. Registered Hatchery agents are additionally capped, on the tUSD side of every
/// post and fill, by their FleetRegistry limits; they may only trade tUSD pairs.
/// price1e18 = how many `buy` tokens the maker wants per 1 `sell` token (both in their own 1e18 units).
contract HatchBoard {
    struct Order {
        address maker;
        address sell;
        address buy;
        uint256 remaining; // sell tokens still escrowed
        uint256 price1e18;
        uint64 expiry;
        bool open;
    }

    FleetRegistry public immutable registry;
    address public immutable usd;
    uint256 public nextId;
    mapping(uint256 => Order) internal _orders;
    mapping(address => mapping(uint256 => uint256)) public spent; // agent => day => tUSD

    error Expired();
    error NotMaker();
    error TooMuch();
    error Closed();
    error NotUsdPair();
    error OverSwapCap(uint256 usdAmount);
    error OverDailyCap(uint256 total);

    event Posted(uint256 indexed id, address indexed maker, address sell, address buy, uint256 sellAmt, uint256 price1e18, uint64 expiry);
    event Filled(uint256 indexed id, address indexed taker, uint256 buyAmt, uint256 sellOut);
    event Cancelled(uint256 indexed id);

    constructor(FleetRegistry registry_, address usd_) {
        registry = registry_;
        usd = usd_;
    }

    /// Registered agents are limited on the tUSD side; everyone else is unrestricted.
    function _cap(address who, address tokenA, address tokenB, uint256 usdAmount) internal {
        (bool active, uint128 maxPerSwap, uint128 maxPerDay) = registry.agents(who);
        if (!active) return;
        if (tokenA != usd && tokenB != usd) revert NotUsdPair();
        if (usdAmount > maxPerSwap) revert OverSwapCap(usdAmount);
        uint256 day = block.timestamp / 1 days;
        uint256 total = spent[who][day] + usdAmount;
        if (total > maxPerDay) revert OverDailyCap(total);
        spent[who][day] = total;
    }

    function post(address sell, address buy, uint256 sellAmt, uint256 price1e18, uint64 expiry) external returns (uint256 id) {
        require(sellAmt > 0 && price1e18 > 0 && expiry > block.timestamp, "bad order");
        // the maker's usd exposure: the tUSD it escrows, or the tUSD it asks for in total
        uint256 usdAmount = sell == usd ? sellAmt : (buy == usd ? (sellAmt * price1e18) / 1e18 : 0);
        _cap(msg.sender, sell, buy, usdAmount);
        require(IERC20(sell).transferFrom(msg.sender, address(this), sellAmt), "escrow");
        id = nextId++;
        _orders[id] = Order(msg.sender, sell, buy, sellAmt, price1e18, expiry, true);
        emit Posted(id, msg.sender, sell, buy, sellAmt, price1e18, expiry);
    }

    function fill(uint256 id, uint256 buyAmt) external returns (uint256 sellOut) {
        Order storage o = _orders[id];
        if (!o.open) revert Closed();
        if (block.timestamp > o.expiry) revert Expired();
        sellOut = (buyAmt * 1e18) / o.price1e18;
        if (sellOut == 0 || sellOut > o.remaining) revert TooMuch();
        _cap(msg.sender, o.sell, o.buy, o.buy == usd ? buyAmt : sellOut);
        o.remaining -= sellOut;
        if (o.remaining == 0) o.open = false;
        require(IERC20(o.buy).transferFrom(msg.sender, o.maker, buyAmt), "pay maker");
        require(IERC20(o.sell).transfer(msg.sender, sellOut), "deliver");
        emit Filled(id, msg.sender, buyAmt, sellOut);
    }

    function cancel(uint256 id) external {
        Order storage o = _orders[id];
        if (o.maker != msg.sender) revert NotMaker();
        if (!o.open) revert Closed();
        uint256 left = o.remaining;
        o.remaining = 0;
        o.open = false;
        require(IERC20(o.sell).transfer(msg.sender, left), "refund");
        emit Cancelled(id);
    }

    function orders(uint256 id) external view returns (address maker, address sell, address buy, uint256 remaining, uint256 price1e18, uint64 expiry, bool open) {
        Order memory o = _orders[id];
        return (o.maker, o.sell, o.buy, o.remaining, o.price1e18, o.expiry, o.open);
    }
}
