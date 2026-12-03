// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @notice Read-only totals for the live v1 vault.
/// Forks Base Sepolia unless already on chain 84532. Reverts on 8453 and in a
/// broadcast context. Sends nothing and reads no key.
///
/// TestnetVault is an ERC-20 with no holder index, so this cannot list wallets.
/// `otherShares` is `totalSupply` minus the burn address. Those shares, plus
/// `totalAssets`, `idle`, and `debt`, are what is still on v1. A v2 deploy does
/// not move them.
contract ReportV1Remainder is Script {
    using stdJson for string;

    error BroadcastDisabled();
    error MainnetBlocked();

    struct Remainder {
        uint256 totalAssets;
        uint256 totalSupply;
        uint256 idle;
        uint256 debt;
        uint256 burnedShares;
        uint256 otherShares;
        uint256 pricePerShare;
    }

    function run() external returns (Remainder memory totals) {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) revert MainnetBlocked();
        totals = read();
        console2.log("vault", _vault());
        console2.log("totalAssets", totals.totalAssets);
        console2.log("totalSupply", totals.totalSupply);
        console2.log("idle", totals.idle);
        console2.log("debt", totals.debt);
        console2.log("burnedShares", totals.burnedShares);
        console2.log("otherShares", totals.otherShares);
        console2.log("pricePerShare", totals.pricePerShare);
        console2.log("no holder index; otherShares is supply minus the burn address");
        console2.log("verification ok");
    }

    /// @notice Totals of the vault in the live manifest. No writes.
    function read() public view returns (Remainder memory totals) {
        TestnetVault vault = TestnetVault(_vault());
        totals.totalAssets = vault.totalAssets();
        totals.totalSupply = vault.totalSupply();
        totals.idle = vault.totalIdle();
        totals.debt = vault.totalDebt();
        totals.burnedShares = vault.balanceOf(BaseConstants.BURN);
        totals.otherShares = totals.totalSupply - totals.burnedShares;
        totals.pricePerShare = vault.pricePerShare();
    }

    function _vault() internal view returns (address) {
        string memory json = vm.readFile(SepoliaManifest.livePath());
        return json.readAddress(".vault");
    }
}
