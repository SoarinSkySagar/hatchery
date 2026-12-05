// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FleetRegistry} from "./FleetRegistry.sol";
import {MirrorOracle} from "./MirrorOracle.sol";

/// @notice Isolated-margin perpetuals (long or short) priced by the mirror oracle. Collateral is tUSD; a vault in this
/// contract pays winners and keeps losers' margin. Only registered, active agents may open, within their margin caps
/// and their own maximum leverage. No funding rate (by design, see the v2 spec).
contract HatchPerp is Ownable {
    struct Position {
        bool isLong;
        uint256 margin; // tUSD 1e18
        uint256 size; // notional USD 1e18
        uint256 entry; // price 1e8
    }

    uint256 public constant DEFAULT_MAX_LEVERAGE_X100 = 300;
    uint256 public constant MAINTENANCE_BPS = 500; // 5 % of size

    FleetRegistry public immutable registry;
    IERC20 public immutable usd;
    MirrorOracle public immutable oracle;
    uint256 public immutable maxStaleness;

    mapping(address => mapping(bytes32 => Position)) internal positions;
    mapping(address => uint256) public maxLeverageX100;
    mapping(address => mapping(uint256 => uint256)) public spent;

    error NotActive(address agent);
    error OverSwapCap(uint256 margin);
    error OverDailyCap(uint256 total);
    error OverLeverage(uint256 levX100, uint256 maxX100);
    error StalePrice();
    error PositionOpen();
    error NoPosition();
    error Healthy();

    event Opened(address indexed agent, bytes32 indexed asset, bool isLong, uint256 margin, uint256 size, uint256 entry);
    event Closed(address indexed agent, bytes32 indexed asset, int256 pnl, uint256 paid);
    event Liquidated(address indexed agent, bytes32 indexed asset, address by);

    constructor(FleetRegistry registry_, IERC20 usd_, MirrorOracle oracle_, uint256 maxStaleness_) Ownable(msg.sender) {
        registry = registry_;
        usd = usd_;
        oracle = oracle_;
        maxStaleness = maxStaleness_;
    }

    function setMaxLeverage(address agent, uint256 levX100) external onlyOwner {
        maxLeverageX100[agent] = levX100;
    }

    function _price(bytes32 asset, bool requireFresh) internal view returns (uint256 p) {
        uint256 at;
        (p, at) = oracle.get(asset);
        if (p == 0 || (requireFresh && block.timestamp > at + maxStaleness)) revert StalePrice();
    }

    function open(bytes32 asset, bool isLong, uint256 margin, uint256 levX100) external {
        (bool active, uint128 maxPerSwap, uint128 maxPerDay) = registry.agents(msg.sender);
        if (!active) revert NotActive(msg.sender);
        if (positions[msg.sender][asset].margin != 0) revert PositionOpen();
        uint256 maxLev = maxLeverageX100[msg.sender] == 0 ? DEFAULT_MAX_LEVERAGE_X100 : maxLeverageX100[msg.sender];
        if (levX100 < 100 || levX100 > maxLev) revert OverLeverage(levX100, maxLev);
        if (margin > maxPerSwap) revert OverSwapCap(margin);
        uint256 day = block.timestamp / 1 days;
        uint256 total = spent[msg.sender][day] + margin;
        if (total > maxPerDay) revert OverDailyCap(total);
        spent[msg.sender][day] = total;
        uint256 p = _price(asset, true);
        require(usd.transferFrom(msg.sender, address(this), margin), "margin in");
        uint256 size = (margin * levX100) / 100;
        positions[msg.sender][asset] = Position(isLong, margin, size, p);
        emit Opened(msg.sender, asset, isLong, margin, size, p);
    }

    function _pnl(Position memory pos, uint256 p) internal pure returns (int256) {
        int256 move = (int256(pos.size) * (int256(p) - int256(pos.entry))) / int256(pos.entry);
        return pos.isLong ? move : -move;
    }

    function equityOf(address agent, bytes32 asset) public view returns (int256) {
        Position memory pos = positions[agent][asset];
        if (pos.margin == 0) return 0;
        (uint256 p,) = oracle.get(asset);
        return int256(pos.margin) + _pnl(pos, p);
    }

    function positionOf(address agent, bytes32 asset) external view returns (bool isLong, uint256 margin, uint256 size, uint256 entry) {
        Position memory pos = positions[agent][asset];
        return (pos.isLong, pos.margin, pos.size, pos.entry);
    }

    /// Closing uses the last posted price even if it is old, so a stop-loss can always get out.
    function close(bytes32 asset) external {
        Position memory pos = positions[msg.sender][asset];
        if (pos.margin == 0) revert NoPosition();
        int256 pnl = _pnl(pos, _price(asset, false));
        int256 equity = int256(pos.margin) + pnl;
        delete positions[msg.sender][asset];
        uint256 paid = 0;
        if (equity > 0) {
            uint256 bal = usd.balanceOf(address(this));
            paid = uint256(equity) > bal ? bal : uint256(equity);
            require(usd.transfer(msg.sender, paid), "pay out");
        }
        emit Closed(msg.sender, asset, pnl, paid);
    }

    function liquidate(address agent, bytes32 asset) external {
        Position memory pos = positions[agent][asset];
        if (pos.margin == 0) revert NoPosition();
        int256 equity = int256(pos.margin) + _pnl(pos, _price(asset, true));
        if (equity >= int256((pos.size * MAINTENANCE_BPS) / 10_000)) revert Healthy();
        delete positions[agent][asset];
        emit Liquidated(agent, asset, msg.sender);
    }
}
