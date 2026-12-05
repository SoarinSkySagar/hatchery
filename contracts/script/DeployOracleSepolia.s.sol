// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {MirrorOracle} from "../src/MirrorOracle.sol";

/// ETH_PRICE_1E8=... forge script script/DeployOracleSepolia.s.sol --rpc-url $SEPOLIA_RPC_URL \
///   --private-key $SEPOLIA_ROOT_KEY --broadcast --slow --gas-estimate-multiplier 1500
contract DeployOracleSepolia is Script {
    function run() external {
        require(block.chainid == 11155111, "Sepolia only");
        vm.startBroadcast();
        MirrorOracle oracle = new MirrorOracle(msg.sender);
        oracle.set(keccak256("ETH"), vm.envUint("ETH_PRICE_1E8"));
        vm.stopBroadcast();
        // the engine adds `oracle` to config/sepolia.json from the broadcast file (vm.writeJson with a key needs a JSON value)
        oracle;
    }
}
