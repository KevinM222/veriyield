// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {WriteSepoliaManifest} from "./WriteSepoliaManifest.s.sol";

/// @notice Point `deployments/base-sepolia.json` back at a saved v1 copy.
/// Prints the diff and does not write unless both `VERIYIELD_ROLLBACK=true`
/// and `VERIYIELD_WRITE_MANIFEST=true`. Does not broadcast and does not read a key.
/// Chain 8453 reverts. The saved copy is `deployments/base-sepolia.v1.json`,
/// taken before a switch. Restoring the file does not move funds and does not
/// clear a keeper; that is `EnableTestnetKeeper` phase `revoke`.
contract RestoreSepoliaV1 is Script {
    error BroadcastDisabled();
    error MainnetBlocked();
    error SnapshotMissing();

    function snapshotPath() public pure returns (string memory) {
        return "./deployments/base-sepolia.v1.json";
    }

    /// @notice True only when a rollback is allowed to replace the live manifest.
    function replacesLive() public view returns (bool) {
        return vm.envOr("VERIYIELD_ROLLBACK", false) && vm.envOr("VERIYIELD_WRITE_MANIFEST", false);
    }

    function run() external returns (string memory changes) {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        string memory saved;
        try vm.readFile(snapshotPath()) returns (string memory contents) {
            saved = contents;
        } catch {
            revert SnapshotMissing();
        }
        if (bytes(saved).length == 0) revert SnapshotMissing();
        string memory live = vm.readFile(SepoliaManifest.livePath());
        changes = new WriteSepoliaManifest().diff(live, saved);
        console2.log("manifest diff (live -> v1 snapshot)");
        console2.log(changes);
        if (!replacesLive()) {
            console2.log("live manifest not replaced");
            return changes;
        }
        vm.writeFile(SepoliaManifest.livePath(), saved);
        console2.log("restored live manifest from v1 snapshot");
    }
}
