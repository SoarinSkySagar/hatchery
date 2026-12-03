// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice Which agent addresses may trade, and their caps. Owned by the fleet root.
/// Utility agents are never registered, so they can never swap.
contract FleetRegistry is Ownable {
    struct Agent {
        bool active;
        uint128 maxPerSwap; // max input amount per swap (input token units)
        uint128 maxPerDay; // max cumulative input per UTC day
    }

    mapping(address => Agent) public agents;

    event AgentSet(address indexed agent, bool active, uint128 maxPerSwap, uint128 maxPerDay);

    constructor(address owner_) Ownable(owner_) {}

    function setAgent(address agent, bool active, uint128 maxPerSwap, uint128 maxPerDay) external onlyOwner {
        agents[agent] = Agent(active, maxPerSwap, maxPerDay);
        emit AgentSet(agent, active, maxPerSwap, maxPerDay);
    }
}
