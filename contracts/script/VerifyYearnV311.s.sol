// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {YearnV311} from "../src/launch/YearnV311.sol";

/// @notice Fork-only byte-for-byte check of Yearn V3.1.1 runtime.
/// On Optimism and Polygon this deploys Yearn's published CreateX payloads
/// first. On Ethereum, Base, Arbitrum, and Avalanche it reads the live code.
/// Never broadcasts.
contract VerifyYearnV311 is Script {
    error BroadcastDisabled();
    error WrongChain(uint256 chainId);
    error ByteMismatch(string what);

    function run() external {
        bool broadcast =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        if (broadcast) revert BroadcastDisabled();

        uint256 chainId = vm.envOr("VERIYIELD_CHAIN_ID", block.chainid);
        _fork(chainId);
        if (block.chainid != chainId) revert WrongChain(block.chainid);

        if (YearnV311.needsLocalDeploy(chainId)) {
            YearnV311.deployPublished(
                vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.init.hex")),
                vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.init.hex")),
                vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.init.hex"))
            );
        }

        bytes memory factoryRef = vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.runtime.hex"));
        bytes memory originalRef = vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.runtime.hex"));
        bytes memory strategyRef = vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.runtime.hex"));
        YearnV311.assertRuntimeBytes(factoryRef, originalRef, strategyRef);

        _row(chainId, "VaultFactory", YearnV311.FACTORY, factoryRef);
        _row(chainId, "VaultOriginal", YearnV311.VAULT_ORIGINAL, originalRef);
        _row(chainId, "TokenizedStrategy", YearnV311.TOKENIZED_STRATEGY, strategyRef);
        console2.log("no broadcast");
    }

    function _fork(uint256 chainId) internal {
        if (chainId == 1) {
            _select(vm.envOr("ETH_RPC_URL", string("https://ethereum.publicnode.com")), "https://1rpc.io/eth", chainId);
        } else if (chainId == 8453) {
            _select(vm.envOr("BASE_RPC_URL", string("https://base.publicnode.com")), "https://mainnet.base.org", chainId);
        } else if (chainId == 42161) {
            _select(vm.envOr("ARBITRUM_RPC_URL", string("https://arb1.arbitrum.io/rpc")), "https://arbitrum.drpc.org", chainId);
        } else if (chainId == 10) {
            _select(vm.envOr("OPTIMISM_RPC_URL", string("https://mainnet.optimism.io")), "https://optimism.publicnode.com", chainId);
        } else if (chainId == 137) {
            _select(
                vm.envOr("POLYGON_RPC_URL", string("https://polygon-bor.publicnode.com")), "https://polygon.drpc.org", chainId
            );
        } else if (chainId == 43114) {
            _select(
                vm.envOr("AVALANCHE_RPC_URL", string("https://avalanche-c-chain-rpc.publicnode.com")),
                "https://avalanche.drpc.org",
                chainId
            );
        } else {
            revert WrongChain(chainId);
        }
    }

    function _select(string memory primary, string memory fallbackRpc, uint256 chainId) internal {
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

    function _row(uint256 chainId, string memory name, address target, bytes memory referenceCode) internal view {
        bytes memory live = target.code;
        bool matched = keccak256(live) == keccak256(referenceCode) && live.length == referenceCode.length;
        if (!matched) revert ByteMismatch(name);
        console2.log("chain", chainId);
        console2.log("contract", name);
        console2.log("address", target);
        console2.log("codehash");
        console2.logBytes32(target.codehash);
        console2.log("match", matched);
        console2.log("bytes", live.length);
    }
}
