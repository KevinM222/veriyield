// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {YearnV311, IYearnFactoryGov} from "../src/launch/YearnV311.sol";
import {SafeThreshold} from "../src/libraries/SafeThreshold.sol";
import {ThresholdSafe} from "../test/mocks/ThresholdSafe.sol";

/// @notice Fork deploy of Yearn V3.1.1 on Optimism or Polygon. Never broadcasts.
/// GOVERNANCE must be Kevin's Safe. The published factory constructor still
/// names Yearn's governance, because that argument is what reproduces the
/// canonical factory address. This script writes the Safe transactions that
/// hand governance to GOVERNANCE and set the protocol fee to 0.
contract DeployYearnV311 is Script {
    error BroadcastDisabled();
    error WrongChain(uint256 chainId);
    error GovernanceRequired();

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

        address governance = vm.envOr("GOVERNANCE", address(0));
        if (governance == address(0)) {
            governance = address(new ThresholdSafe(2));
            console2.log("GOVERNANCE unset; deployed ThresholdSafe", governance);
        }
        if (!SafeThreshold.atLeastTwo(governance)) revert GovernanceRequired();

        YearnV311.deployPublished(
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.init.hex"))
        );
        YearnV311.assertRuntimeMatch();

        string memory path = string.concat("./deployments/yearn-v311-", vm.toString(chainId), ".candidate.json");
        vm.writeFile(path, _safeJson(governance));
        console2.log("chain", chainId);
        console2.log("factory", YearnV311.FACTORY);
        console2.log("original", YearnV311.VAULT_ORIGINAL);
        console2.log("strategy", YearnV311.TOKENIZED_STRATEGY);
        console2.log("governance now", IYearnFactoryGov(YearnV311.FACTORY).governance());
        console2.log("target governance", governance);
        console2.log("wrote", path);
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

    function _safeJson(address governance) internal view returns (string memory) {
        address factory = YearnV311.FACTORY;
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(block.chainid),
            '","meta":{"name":"Yearn V3.1.1 governance handoff"},"transactions":[',
            _tx(factory, abi.encodeCall(IYearnFactoryGov.transferGovernance, (governance))),
            ",",
            _tx(factory, abi.encodeCall(IYearnFactoryGov.acceptGovernance, ())),
            ",",
            _tx(factory, abi.encodeCall(IYearnFactoryGov.set_protocol_fee_recipient, (governance))),
            ",",
            _tx(factory, abi.encodeCall(IYearnFactoryGov.set_protocol_fee_bps, (uint16(0)))),
            "]}"
        );
    }

    function _tx(address to, bytes memory data) internal pure returns (string memory) {
        return string.concat(
            '{"to":"',
            vm.toString(to),
            '","value":"0","data":"',
            vm.toString(data),
            '","operation":0}'
        );
    }
}
