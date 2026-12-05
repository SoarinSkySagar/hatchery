// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Real-market prices (USD, 8 decimals) posted by the Hatchery keeper, so testnet P&L tracks the real market.
contract MirrorOracle {
    struct Price {
        uint128 price1e8;
        uint64 updatedAt;
    }

    address public keeper;
    mapping(bytes32 => Price) internal prices;

    error NotKeeper();

    event PriceSet(bytes32 indexed asset, uint256 price1e8, uint256 updatedAt);

    constructor(address keeper_) {
        keeper = keeper_;
    }

    function set(bytes32 asset, uint256 price1e8) external {
        if (msg.sender != keeper) revert NotKeeper();
        prices[asset] = Price(uint128(price1e8), uint64(block.timestamp));
        emit PriceSet(asset, price1e8, block.timestamp);
    }

    function get(bytes32 asset) external view returns (uint256 price1e8, uint256 updatedAt) {
        Price memory p = prices[asset];
        return (p.price1e8, p.updatedAt);
    }
}
