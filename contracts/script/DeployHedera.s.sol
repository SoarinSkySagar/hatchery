// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {FleetRegistry} from "../src/FleetRegistry.sol";
import {MirrorOracle} from "../src/MirrorOracle.sol";
import {HatchAMM} from "../src/HatchAMM.sol";
import {HatchPerp} from "../src/HatchPerp.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// ETH_PRICE_1E8=... HBAR_PRICE_1E8=... AMM_HBAR=300 forge script script/DeployHedera.s.sol \
///   --rpc-url https://testnet.hashio.io/api --private-key $HEDERA_OPERATOR_KEY --broadcast --slow
/// Values sent through the Hashio relay are in weibars (1 HBAR = 1e18); contracts see tinybars (1 HBAR = 1e8).
contract DeployHedera is Script {
    function run() external {
        require(block.chainid == 296, "Hedera testnet only");
        uint256 ethP = vm.envUint("ETH_PRICE_1E8");
        uint256 hbarP = vm.envUint("HBAR_PRICE_1E8");
        uint256 ammHbar = vm.envUint("AMM_HBAR");

        vm.startBroadcast();
        address me = msg.sender;
        MockERC20 usd = new MockERC20("Hatchery USD (Hedera)", "tUSD");
        FleetRegistry registry = new FleetRegistry(me);
        MirrorOracle oracle = new MirrorOracle(me);
        oracle.set(keccak256("ETH"), ethP);
        oracle.set(keccak256("HBAR"), hbarP);
        HatchAMM amm = new HatchAMM(registry, usd, oracle, 8);
        HatchPerp perp = new HatchPerp(registry, usd, oracle, 900);

        uint256 ammUsd = (ammHbar * hbarP * 1e18) / 1e8; // pool starts at the real price
        usd.mint(me, ammUsd + 1_000_000 ether);
        usd.approve(address(amm), ammUsd);
        amm.addLiquidity{value: ammHbar * 1 ether}(ammUsd);
        usd.transfer(address(perp), 1_000_000 ether); // the perp vault
        registry.setAgent(me, true, type(uint128).max, type(uint128).max); // the keeper rebalances the pool
        vm.stopBroadcast();

        string memory o = "hedera";
        vm.serializeAddress(o, "tUSD", address(usd));
        vm.serializeAddress(o, "registry", address(registry));
        vm.serializeAddress(o, "oracle", address(oracle));
        vm.serializeAddress(o, "amm", address(amm));
        vm.serializeAddress(o, "perp", address(perp));
        string memory json = vm.serializeAddress(o, "owner", me);
        vm.writeJson(json, "../config/hedera.json");
        console.log("amm", address(amm), "perp", address(perp));
    }
}
