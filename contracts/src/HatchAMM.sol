// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FleetRegistry} from "./FleetRegistry.sol";
import {MirrorOracle} from "./MirrorOracle.sol";

/// @notice HBAR <> tUSD constant-product pool on Hedera EVM. Only registered, active agents may swap, within their
/// per-swap and per-day caps (valued in USD through the mirror oracle). On Hedera msg.value is in tinybars.
contract HatchAMM is Ownable {
    bytes32 public constant HBAR = keccak256("HBAR");

    FleetRegistry public immutable registry;
    IERC20 public immutable usd;
    MirrorOracle public immutable oracle;
    uint8 public immutable hbarDecimals;

    uint256 public reserveHbar;
    uint256 public reserveUsd;
    /// agent => day => USD (1e18) swapped
    mapping(address => mapping(uint256 => uint256)) public spent;

    error NotActive(address agent);
    error OverSwapCap(uint256 usdIn);
    error OverDailyCap(uint256 total);
    error Slippage();
    error ZeroIn();

    event Swap(address indexed agent, bool hbarIn, uint256 amountIn, uint256 amountOut, uint256 usdValue);

    constructor(FleetRegistry registry_, IERC20 usd_, MirrorOracle oracle_, uint8 hbarDecimals_) Ownable(msg.sender) {
        registry = registry_;
        usd = usd_;
        oracle = oracle_;
        hbarDecimals = hbarDecimals_;
    }

    function addLiquidity(uint256 usdAmount) external payable onlyOwner {
        require(usd.transferFrom(msg.sender, address(this), usdAmount), "usd in");
        reserveHbar += msg.value;
        reserveUsd += usdAmount;
    }

    function usdValueOfHbar(uint256 hbarAmount) public view returns (uint256) {
        (uint256 p,) = oracle.get(HBAR);
        return (hbarAmount * p * 1e18) / (1e8 * 10 ** hbarDecimals);
    }

    /// Pool price in USD per HBAR, 8 decimals.
    function spotPrice1e8() public view returns (uint256) {
        if (reserveHbar == 0) return 0;
        return (reserveUsd * 1e8 * 10 ** hbarDecimals) / (reserveHbar * 1e18);
    }

    function _check(uint256 usdIn) internal {
        (bool active, uint128 maxPerSwap, uint128 maxPerDay) = registry.agents(msg.sender);
        if (!active) revert NotActive(msg.sender);
        if (usdIn > maxPerSwap) revert OverSwapCap(usdIn);
        uint256 day = block.timestamp / 1 days;
        uint256 total = spent[msg.sender][day] + usdIn;
        if (total > maxPerDay) revert OverDailyCap(total);
        spent[msg.sender][day] = total;
    }

    function _out(uint256 amountIn, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        uint256 inWithFee = amountIn * 997;
        return (inWithFee * rOut) / (rIn * 1000 + inWithFee);
    }

    function swapHbarForUsd(uint256 minOut) external payable returns (uint256 out) {
        if (msg.value == 0) revert ZeroIn();
        uint256 v = usdValueOfHbar(msg.value);
        _check(v);
        out = _out(msg.value, reserveHbar, reserveUsd);
        if (out < minOut) revert Slippage();
        reserveHbar += msg.value;
        reserveUsd -= out;
        require(usd.transfer(msg.sender, out), "usd out");
        emit Swap(msg.sender, true, msg.value, out, v);
    }

    function swapUsdForHbar(uint256 amountIn, uint256 minOut) external returns (uint256 out) {
        if (amountIn == 0) revert ZeroIn();
        _check(amountIn);
        out = _out(amountIn, reserveUsd, reserveHbar);
        if (out < minOut) revert Slippage();
        require(usd.transferFrom(msg.sender, address(this), amountIn), "usd in");
        reserveUsd += amountIn;
        reserveHbar -= out;
        (bool ok,) = payable(msg.sender).call{value: out}("");
        require(ok, "hbar out");
        emit Swap(msg.sender, false, amountIn, out, amountIn);
    }
}
