// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {WriteSepoliaManifest} from "./WriteSepoliaManifest.s.sol";

/// @notice Point `deployments/base-sepolia.json` back at a saved v1 copy.
/// Prints the diff and does not write unless both `VERIYIELD_ROLLBACK=true`
/// and `VERIYIELD_WRITE_MANIFEST=true`. Does not broadcast and does not read a key.
/// Chain 8453 reverts. The saved copy is `deployments/base-sepolia.v1.json`,
/// taken before a switch. Restoring the file does not move funds and does not
/// clear a keeper; that is `EnableTestnetKeeper` phase `revoke`.
///
/// A restore also requires the snapshot vault to be the live v1 vault
/// `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` and `"broadcast": true`.
contract RestoreSepoliaV1 is Script {
    using stdJson for string;

    /// @dev The vault in `deployments/base-sepolia.json` before any v2 switch.
    address public constant V1_VAULT = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;

    error BroadcastDisabled();
    error MainnetBlocked();
    error SnapshotMissing();
    error SnapshotVaultMismatch(address vault);
    error SnapshotNotBroadcast();

    function snapshotPath() public pure returns (string memory) {
        return "./deployments/base-sepolia.v1.json";
    }

    /// @notice True only when a rollback is allowed to replace the live manifest.
    function replacesLive() public view returns (bool) {
        return vm.envOr("VERIYIELD_ROLLBACK", false) && vm.envOr("VERIYIELD_WRITE_MANIFEST", false);
    }

    function run() external returns (string memory changes) {
        return _run(replacesLive(), snapshotPath());
    }

    /// @notice {run} for one snapshot and an explicit replace flag. Tests pass
    /// their own snapshot path so they do not share `base-sepolia.v1.json`.
    function runWith(bool replace, string memory snapshot) external returns (string memory changes) {
        return _run(replace, snapshot);
    }

    function _run(bool replace, string memory snapshot) internal returns (string memory changes) {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        string memory saved;
        try vm.readFile(snapshot) returns (string memory contents) {
            saved = contents;
        } catch {
            revert SnapshotMissing();
        }
        if (bytes(saved).length == 0) revert SnapshotMissing();
        string memory live = vm.readFile(SepoliaManifest.livePath());
        changes = new WriteSepoliaManifest().diff(live, saved);
        console2.log("manifest diff (live -> v1 snapshot)");
        console2.log(changes);
        if (!replace) {
            console2.log("live manifest not replaced");
            return changes;
        }
        _assertV1Snapshot(saved);
        vm.writeFile(SepoliaManifest.livePath(), saved);
        console2.log("restored live manifest from v1 snapshot");
    }

    /// @dev The dashboard gate only moves back to the known v1 deployment.
    function _assertV1Snapshot(string memory saved) internal pure {
        address vault = saved.readAddress(".vault");
        if (vault != V1_VAULT) revert SnapshotVaultMismatch(vault);
        if (!saved.readBool(".broadcast")) revert SnapshotNotBroadcast();
    }
}
