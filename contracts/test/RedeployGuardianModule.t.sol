// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {RedeployGuardianModule} from "../script/RedeployGuardianModule.s.sol";
import {PRE_SHUTDOWN_FORK_BLOCK} from "./PreShutdownFork.sol";

contract ThresholdStub {
    uint256 internal immutable stored;

    constructor(uint256 threshold_) {
        stored = threshold_;
    }

    function getThreshold() external view returns (uint256) {
        return stored;
    }
}

/// @notice Owner gates and calldata shape. No RPC.
contract RedeployGuardianModuleGuardTest is Test {
    RedeployGuardianModule internal script;

    function setUp() public {
        script = new RedeployGuardianModule();
    }

    function test_broadcastRefuses() public {
        vm.expectRevert(RedeployGuardianModule.BroadcastRefused.selector);
        script.runAs(true);
    }

    function test_mainnetIsBlockedBeforeAnyFork() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(RedeployGuardianModule.MainnetBlocked.selector);
        script.run();
    }

    function test_revertsWhenTheModuleHasNoCode() public {
        vm.chainId(TestnetConstants.CHAIN_ID);
        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.NoCode.selector, script.MODULE()));
        script.run();
    }

    function test_requireSafeOwnerRejectsZeroTempGuardianAndLowThreshold() public {
        address sec = script.SEC();
        address guardian = script.GUARDIAN();
        address module = script.MODULE();

        vm.expectRevert(RedeployGuardianModule.ZeroOwner.selector);
        script.requireSafeOwner(address(0), guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.TempOwner.selector, sec));
        script.requireSafeOwner(sec, guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.TempOwner.selector, module));
        script.requireSafeOwner(module, guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.OwnerIsGuardian.selector, guardian));
        script.requireSafeOwner(guardian, guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.NotASafe.selector, address(0xBEEF)));
        script.requireSafeOwner(address(0xBEEF), guardian);

        ThresholdStub one = new ThresholdStub(1);
        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.SafeThreshold.selector, 1));
        script.requireSafeOwner(address(one), guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployGuardianModule.OwnerIsGuardian.selector, address(one)));
        script.requireSafeOwner(address(one), address(one));

        ThresholdStub two = new ThresholdStub(2);
        script.requireSafeOwner(address(two), guardian);
    }

    function test_roleCallsEncodeTheGuardianMaskAndAFullClear() public view {
        (bytes memory grant, bytes memory revoke) = script.roleCalls(address(0xBEEF));
        assertEq(_selector(grant), VeriYieldRoleManager.setRole.selector);
        assertEq(_selector(revoke), VeriYieldRoleManager.setRole.selector);
        (address grantWho, uint256 grantBits) = abi.decode(_payload(grant), (address, uint256));
        (address revokeWho, uint256 revokeBits) = abi.decode(_payload(revoke), (address, uint256));
        assertEq(grantWho, address(0xBEEF));
        assertEq(grantBits, VaultRoles.GUARDIAN_ROLES);
        assertEq(grantBits, 8384);
        assertEq(revokeWho, script.MODULE());
        assertEq(revokeBits, 0);
    }

    function _selector(bytes memory data) internal pure returns (bytes4 sel) {
        assembly {
            sel := mload(add(data, 32))
        }
    }

    function _payload(bytes memory data) internal pure returns (bytes memory payload) {
        payload = new bytes(data.length - 4);
        for (uint256 i = 0; i < payload.length; i++) payload[i] = data[i + 4];
    }
}

/// @notice Replacement module on a Base Sepolia fork. No broadcast.
contract RedeployGuardianModuleForkTest is Test {
    function test_fork_roleManagerBlocksTheSwapAndTheSafeCanLatchTwoKey() public {
        // The script forks the live tip only when the chain id is not Base Sepolia.
        // Fork the pre-shutdown block first so that script keeps this state.
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), PRE_SHUTDOWN_FORK_BLOCK);
        RedeployGuardianModule script = new RedeployGuardianModule();
        script.run();

        assertGt(script.forkBlock(), 0);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        assertTrue(script.usedRealSafe());
        assertEq(script.safeThreshold(), 2);
        assertGt(script.ownerSafe().code.length, 0);
        assertTrue(script.safeOwnerA() != address(0) && script.safeOwnerA() != script.safeOwnerB());

        GuardianModule replacement = GuardianModule(script.replacement());
        GuardianModule live = GuardianModule(script.MODULE());
        TestnetVault vault = TestnetVault(script.VAULT());

        assertEq(replacement.OWNER_SAFE(), script.ownerSafe());
        assertFalse(replacement.testnetMode());
        assertTrue(replacement.enforceSafeThreshold());
        assertTrue(replacement.requiresLooseningConfirm());
        assertTrue(replacement.closed());
        assertEq(replacement.hook(), script.HOOK());
        assertTrue(replacement.twoKeyShutdown());
        assertGt(replacement.twoKeyEnabledAt(), 0);
        assertFalse(replacement.shutdownConfirmed());

        assertEq(live.OWNER_SAFE(), script.SEC());
        assertFalse(live.twoKeyShutdown());
        assertTrue(live.testnetMode());
        assertFalse(live.enforceSafeThreshold());

        assertTrue(script.roleGrantBlocked());
        assertTrue(script.roleRevokeBlocked());
        assertTrue(script.roleBatchBlocked());
        assertEq(script.roleRevertBits(), VaultRoles.EMERGENCY_MANAGER);
        assertEq(vault.roles(script.MODULE()), VaultRoles.GUARDIAN_ROLES);
        assertEq(vault.roles(address(replacement)), 0);
        assertTrue(TimelockController(payable(script.TL72())).isOperation(script.roleOpId()));
        assertFalse(TimelockController(payable(script.TL72())).isOperationDone(script.roleOpId()));

        assertTrue(script.cancellerNotSent());
        assertTrue(
            TimelockController(payable(script.TL48())).hasRole(
                TimelockController(payable(script.TL48())).CANCELLER_ROLE(), script.MODULE()
            )
        );
        assertTrue(
            TimelockController(payable(script.TL72())).hasRole(
                TimelockController(payable(script.TL72())).CANCELLER_ROLE(), script.MODULE()
            )
        );
        assertFalse(
            TimelockController(payable(script.TL72())).hasRole(
                TimelockController(payable(script.TL72())).CANCELLER_ROLE(), address(replacement)
            )
        );

        assertTrue(script.roundTripBefore());
        assertTrue(script.roundTripAfter());
        assertTrue(script.hookRejectsReplacement());
        assertTrue(script.newShutdownBlocked());
        assertTrue(script.twoKeyFromSafe());
        assertTrue(script.safeExecsRan());
        assertTrue(script.shutdownAloneBlockedAfterSwitch());
        assertTrue(script.eoaConfirmBlocked());
        assertTrue(script.singleSigBlocked());
        assertTrue(script.safeConfirmBlocked());
        assertTrue(script.directSafeConfirmBlocked());

        assertTrue(script.oldModuleShutVault());
        assertTrue(vault.isShutdown());
        assertEq(live.shutdownAt() > 0, true);
        assertTrue(script.depositClosedAfterShutdown());
        assertEq(vault.maxDeposit(script.DEPLOYER()), 0);
        assertTrue(script.withdrawAfterShutdown());
        assertEq(script.holderWithdrawn(), script.ROUND_TRIP());

        assertEq(OracleDepositHook(script.HOOK()).GUARDIAN_MODULE(), script.MODULE());
        assertEq(AllocatorGuard(script.GUARD()).GUARDIAN_MODULE(), script.MODULE());
        assertEq(VeriYieldRoleManager(script.ROLE_MANAGER()).GUARDIAN_MODULE(), script.MODULE());
        assertEq(TestnetDirectAaveStrategy(script.STRATEGY()).emergencyAdmin(), script.MODULE());
        assertEq(VeriYieldRoleManager(script.ROLE_MANAGER()).OWNER(), script.TL72());
        assertFalse(GuardianModule(script.V1_MODULE()).twoKeyShutdown());
        assertTrue(script.v1Untouched());

        assertEq(_selector(script.grantCalldata()), VeriYieldRoleManager.setRole.selector);
        assertEq(_selector(script.roleScheduleCalldata()), TimelockController.scheduleBatch.selector);
        assertEq(_selector(script.roleExecuteCalldata()), TimelockController.executeBatch.selector);
        assertEq(_selector(script.canceller48Schedule()), TimelockController.scheduleBatch.selector);
        assertGt(script.canceller72Execute().length, 4);
    }

    function _selector(bytes memory data) internal pure returns (bytes4 sel) {
        assembly {
            sel := mload(add(data, 32))
        }
    }
}
