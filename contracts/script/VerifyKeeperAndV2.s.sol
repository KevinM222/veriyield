// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {VerifyLiveSepolia} from "./VerifyLiveSepolia.s.sol";

/// @notice Read-only checks for a keeper and for a v2 system.
/// Forks Base Sepolia unless already on chain 84532. Reverts on 8453 and in a
/// broadcast context. Sends no transactions and reads no private key.
///
/// The live vault's TL72 grant is checked on every run: the named spec OR is
/// 7303 and the granted mask is 3207. 7431 is the wrong printed total.
/// `VERIYIELD_KEEPER` adds the keeper checks. `VERIYIELD_V2_MANIFEST` adds the
/// v2 checks against that file (a candidate manifest, not the live one).
contract VerifyKeeperAndV2 is Script {
    using stdJson for string;

    error BroadcastDisabled();
    error MainnetBlocked();
    error CheckFailed(string what);

    uint256 internal constant WRONG_PRINTED_TL72 = 7431;

    function run() external {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) revert MainnetBlocked();

        checkMask();
        address keeper = vm.envOr("VERIYIELD_KEEPER", address(0));
        if (keeper != address(0)) checkKeeper(keeper);
        string memory v2Path = vm.envOr("VERIYIELD_V2_MANIFEST", string(""));
        if (bytes(v2Path).length != 0) checkV2(v2Path);
        console2.log("verification ok");
    }

    /// @notice The live timelock 72 grant matches the named bits, not the printed 7431.
    function checkMask() public view {
        VerifyLiveSepolia.Manifest memory live = _live();
        if (VaultRoles.SPEC_NAMED_TL72 != 7303) revert CheckFailed("named tl72");
        if (VaultRoles.TL72_ROLES != 3207) revert CheckFailed("granted tl72");
        if (WRONG_PRINTED_TL72 == VaultRoles.SPEC_NAMED_TL72) revert CheckFailed("printed 7431");
        if (WRONG_PRINTED_TL72 == VaultRoles.TL72_ROLES) revert CheckFailed("printed 7431 granted");
        if (TestnetVault(live.vault).roles(live.timelock72) != VaultRoles.TL72_ROLES) revert CheckFailed("tl72 roles");
        console2.log("tl72", VaultRoles.TL72_ROLES);
        console2.log("tl72 named", VaultRoles.SPEC_NAMED_TL72);
    }

    /// @notice Keeper wiring, allocator role, no owner, no tokens, and the chain guard's view.
    function checkKeeper(address keeper) public view {
        if (block.chainid != TestnetConstants.CHAIN_ID) revert CheckFailed("chain");
        VerifyLiveSepolia.Manifest memory live = _live();
        TestnetKeeper bound = TestnetKeeper(payable(keeper));
        if (keeper.code.length == 0 || keeper.code.length > 24_576) revert CheckFailed("keeper code");
        if (address(bound.vault()) != live.vault) revert CheckFailed("keeper vault");
        if (address(bound.strategy()) != live.strategy) revert CheckFailed("keeper strategy");
        if (address(bound.reporter()) != live.reporter) revert CheckFailed("keeper reporter");
        if (address(bound.guard()) != live.allocatorGuard) revert CheckFailed("keeper guard");
        if (!AllocatorGuard(live.allocatorGuard).allocators(keeper)) revert CheckFailed("keeper allocator");
        if (TestnetVault(live.vault).roles(keeper) != 0) revert CheckFailed("keeper vault role");
        if (keeper.balance != 0) revert CheckFailed("keeper eth");
        if (IERC20(live.usdc).balanceOf(keeper) != 0) revert CheckFailed("keeper usdc");
        if (IERC20(live.aUsdc).balanceOf(keeper) != 0) revert CheckFailed("keeper aToken");
        (bool ownerOk,) = keeper.staticcall(abi.encodeWithSignature("owner()"));
        if (ownerOk) revert CheckFailed("keeper owner");
        // preview() reverts MainnetBlocked on 8453. On 84532 it is a view.
        bound.preview();
        console2.log("keeper", keeper);
    }

    /// @notice v2 events, emergency admin, second proposer, and deployer separation.
    function checkV2(string memory path) public view {
        if (keccak256(bytes(path)) == keccak256(bytes(SepoliaManifest.livePath()))) revert CheckFailed("live path");
        string memory json = vm.readFile(path);
        if (json.readUint(".chainId") != TestnetConstants.CHAIN_ID) revert CheckFailed("v2 chain");
        SepoliaManifest.System memory system = _system(json);
        _checkV2(system);
    }

    /// @notice Same v2 checks against addresses already in memory. Used by the fork test.
    function checkV2System(SepoliaManifest.System memory system) external view {
        _checkV2(system);
    }

    function _checkV2(SepoliaManifest.System memory system) internal view {
        if (block.chainid != TestnetConstants.CHAIN_ID) revert CheckFailed("chain");
        if (system.owner == address(0) || system.deployer == address(0) || system.owner == system.deployer) {
            revert CheckFailed("owner is deployer");
        }
        if (system.proposer2 == address(0) || system.proposer2 == system.deployer || system.proposer2 == system.owner) {
            revert CheckFailed("proposer2");
        }
        TestnetVault vault = TestnetVault(system.vault);
        if (!_hasTopic(system.vault.code, keccak256("Deposit(address,address,uint256,uint256)"))) {
            revert CheckFailed("deposit event");
        }
        if (!_hasTopic(system.vault.code, keccak256("Withdraw(address,address,address,uint256,uint256)"))) {
            revert CheckFailed("withdraw event");
        }
        if (!_hasTopic(system.vault.code, keccak256("Reported(uint256,uint256)"))) revert CheckFailed("reported event");

        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(system.strategy);
        if (strategy.emergencyAdmin() != system.guardianModule) revert CheckFailed("emergency admin");
        if (strategy.isShutdown()) revert CheckFailed("strategy shutdown");
        if (strategy.vault() != system.vault) revert CheckFailed("strategy vault");

        if (vault.roles(system.deployer) != 0) revert CheckFailed("deployer vault role");
        if (vault.roles(system.timelock72) != VaultRoles.TL72_ROLES) revert CheckFailed("v2 tl72");
        GuardianModule gm = GuardianModule(system.guardianModule);
        if (gm.DEPLOYER() != system.deployer) revert CheckFailed("deployer");
        if (gm.OWNER_SAFE() != system.owner) revert CheckFailed("owner");
        if (gm.guardian() != system.guardian) revert CheckFailed("guardian");
        _timelock(system.timelock48, system.deployer, system.owner, system.proposer2, system.guardianModule);
        _timelock(system.timelock72, system.deployer, system.owner, system.proposer2, system.guardianModule);
        console2.log("v2 vault", system.vault);
        console2.log("v2 proposer2", system.proposer2);
    }

    function _live() internal view returns (VerifyLiveSepolia.Manifest memory live) {
        string memory json = vm.readFile("./deployments/base-sepolia.json");
        live.usdc = json.readAddress(".usdc");
        live.aavePool = json.readAddress(".aavePool");
        live.aUsdc = json.readAddress(".aUsdc");
        live.usdcUsdFeed = json.readAddress(".usdcUsdFeed");
        live.vault = json.readAddress(".vault");
        live.strategy = json.readAddress(".strategy");
        live.hook = json.readAddress(".hook");
        live.sequencerBypass = json.readAddress(".sequencerBypass");
        live.guardian = json.readAddress(".guardian");
        live.guardianModule = json.readAddress(".guardianModule");
        live.allocator = json.readAddress(".allocator");
        live.allocatorGuard = json.readAddress(".allocatorGuard");
        live.reporter = json.readAddress(".reporter");
        live.roleManager = json.readAddress(".roleManager");
        live.timelock48 = json.readAddress(".timelock48");
        live.timelock72 = json.readAddress(".timelock72");
    }

    function _system(string memory json) internal view returns (SepoliaManifest.System memory system) {
        system.usdc = json.readAddress(".usdc");
        system.aavePool = json.readAddress(".aavePool");
        system.aUsdc = json.readAddress(".aUsdc");
        system.usdcUsdFeed = json.readAddress(".usdcUsdFeed");
        system.vault = json.readAddress(".vault");
        system.strategy = json.readAddress(".strategy");
        system.hook = json.readAddress(".hook");
        system.sequencerBypass = json.readAddress(".sequencerBypass");
        system.guardian = json.readAddress(".guardian");
        system.guardianModule = json.readAddress(".guardianModule");
        system.allocator = json.readAddress(".allocator");
        system.allocatorGuard = json.readAddress(".allocatorGuard");
        system.reporter = json.readAddress(".reporter");
        system.roleManager = json.readAddress(".roleManager");
        system.timelock48 = json.readAddress(".timelock48");
        system.timelock72 = json.readAddress(".timelock72");
        system.proposer2 = json.readAddress(".proposer2");
        system.deployer = json.readAddress(".deployer");
        system.owner = json.readAddress(".owner");
        system.keeper = json.readAddressOr(".keeper", address(0));
    }

    function _timelock(address timelock, address deployer, address owner, address proposer2, address guardianModule)
        internal
        view
    {
        TimelockController tl = TimelockController(payable(timelock));
        if (tl.getMinDelay() != TestnetConstants.DELAY) revert CheckFailed("timelock delay");
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), deployer)) revert CheckFailed("deployer admin");
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), owner)) revert CheckFailed("owner admin");
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), proposer2)) revert CheckFailed("proposer2 admin");
        if (!tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), timelock)) revert CheckFailed("self admin");
        if (!tl.hasRole(tl.PROPOSER_ROLE(), owner) || !tl.hasRole(tl.EXECUTOR_ROLE(), owner)) {
            revert CheckFailed("owner proposer");
        }
        if (!tl.hasRole(tl.PROPOSER_ROLE(), proposer2) || !tl.hasRole(tl.EXECUTOR_ROLE(), proposer2)) {
            revert CheckFailed("second proposer");
        }
        if (!tl.hasRole(tl.CANCELLER_ROLE(), guardianModule)) revert CheckFailed("guardian canceller");
        if (tl.hasRole(tl.PROPOSER_ROLE(), deployer) || tl.hasRole(tl.EXECUTOR_ROLE(), deployer)) {
            revert CheckFailed("deployer timelock role");
        }
    }

    function _hasTopic(bytes memory code, bytes32 topic) internal pure returns (bool) {
        if (code.length < 32) return false;
        for (uint256 i = 0; i <= code.length - 32; i++) {
            bytes32 word;
            assembly {
                word := mload(add(add(code, 32), i))
            }
            if (word == topic) return true;
        }
        return false;
    }
}
