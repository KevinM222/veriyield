// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {YearnV311, IYearnFactoryGov} from "../src/launch/YearnV311.sol";
import {MainnetReadiness} from "../src/launch/MainnetReadiness.sol";

/// @notice Fork deploy of Yearn V3.1.1 on Optimism or Polygon. Never broadcasts.
/// The published factory constructor names Yearn InitGov. That is the
/// governance this launch accepts. This script does not transfer governance
/// and does not change the protocol fee.
contract DeployYearnV311 is Script {
    error BroadcastDisabled();
    error WrongChain(uint256 chainId);

    function run() external {
        bool broadcast =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        if (broadcast) revert BroadcastDisabled();

        uint256 chainId = vm.envOr("VERIYIELD_CHAIN_ID", uint256(10));
        if (chainId == 10) {
            _fork(
                vm.envOr("OPTIMISM_RPC_URL", string("https://mainnet.optimism.io")),
                "https://optimism.publicnode.com",
                chainId
            );
        } else if (chainId == 137) {
            _fork(
                vm.envOr("POLYGON_RPC_URL", string("https://polygon-bor.publicnode.com")),
                "https://polygon.drpc.org",
                chainId
            );
        } else {
            revert WrongChain(chainId);
        }
        if (block.chainid != chainId) revert WrongChain(block.chainid);

        YearnV311.deployPublished(
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.init.hex"))
        );
        MainnetReadiness.requireYearnReady();

        console2.log("chain", chainId);
        console2.log("factory", YearnV311.FACTORY);
        console2.log("original", YearnV311.VAULT_ORIGINAL);
        console2.log("strategy", YearnV311.TOKENIZED_STRATEGY);
        console2.log("governance", IYearnFactoryGov(YearnV311.FACTORY).governance());
        console2.log("no broadcast");
    }

    /// @dev Public RPCs sometimes cannot serve the block they just named.
    /// Retry the primary URL, then the fallback.
    function _fork(string memory primary, string memory fallbackRpc, uint256 chainId) internal {
        string[2] memory rpcs = [primary, fallbackRpc];
        for (uint256 attempt; attempt < 2; ++attempt) {
            for (uint256 i; i < 2; ++i) {
                try vm.createSelectFork(rpcs[i]) returns (uint256) {
                    if (block.chainid == chainId && block.number != 0) return;
                } catch {}
            }
        }
        revert WrongChain(chainId);
    }
}
