// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {SystemTest} from "./System.sol";
import {PostDeployAssertions} from "../src/launch/PostDeployAssertions.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";

contract LaunchTest is SystemTest {
    function test_postDeployAssertions() public {
        PostDeployAssertions.System memory system = PostDeployAssertions.System({
            launch: address(launch),
            ownerSafe: owner,
            guardian: guardian,
            allocator: allocator,
            vault: vaultAddr,
            strategy: strategyAddr,
            lock: lockAddr,
            roleManager: rmAddr,
            hook: hookAddr,
            guard: guardAddr,
            guardianModule: gmAddr,
            reporter: reporterAddr,
            timelock48: tl48,
            timelock72: tl72
        });
        new PostDeployAssertions().assertAll(system);
        GuardianModule gm = GuardianModule(gmAddr);
        assertFalse(gm.testnetMode());
        assertTrue(gm.enforceSafeThreshold());
        assertTrue(gm.requiresLooseningConfirm());
    }

    function test_eoaOwnerCannotEnableTwoKey() public {
        vm.prank(owner);
        vm.expectRevert(GuardianModule.SafeThreshold.selector);
        GuardianModule(gmAddr).enableTwoKeyShutdown();
    }

    /// @dev Spec v1.1 names TL72's roles. Their bits OR to 7303. DEBT_PURCHASER is not granted.
    /// The printed total 7431 is that mask with MAX_DEBT removed and
    /// DEPOSIT_LIMIT added, so 7303 is the mask that matches the role list.
    function test_tl72MaskMatchesNamedRolesAndOnChainGrants() public view {
        uint256 named = VaultRoles.ADD_STRATEGY_MANAGER | VaultRoles.REVOKE_STRATEGY_MANAGER
            | VaultRoles.FORCE_REVOKE_MANAGER | VaultRoles.MAX_DEBT_MANAGER | VaultRoles.MINIMUM_IDLE_MANAGER
            | VaultRoles.PROFIT_UNLOCK_MANAGER | VaultRoles.DEBT_PURCHASER;

        assertEq(named, 7303, "named TL72 bits");
        assertEq(VaultRoles.SPEC_NAMED_TL72, named);
        assertEq(VaultRoles.TL72_ROLES, named - VaultRoles.DEBT_PURCHASER, "granted mask drops buy_debt");
        assertEq(VaultRoles.TL72_ROLES, 3207);
        assertEq(vault().roles(tl72), VaultRoles.TL72_ROLES, "TL72 on-chain grant");
        assertEq(vault().roles(tl72) & VaultRoles.DEBT_PURCHASER, 0);

        assertEq(vault().roles(tl72) & VaultRoles.ADD_STRATEGY_MANAGER, VaultRoles.ADD_STRATEGY_MANAGER);
        assertEq(vault().roles(tl72) & VaultRoles.REVOKE_STRATEGY_MANAGER, VaultRoles.REVOKE_STRATEGY_MANAGER);
        assertEq(vault().roles(tl72) & VaultRoles.FORCE_REVOKE_MANAGER, VaultRoles.FORCE_REVOKE_MANAGER);
        assertEq(vault().roles(tl72) & VaultRoles.MAX_DEBT_MANAGER, VaultRoles.MAX_DEBT_MANAGER);
        assertEq(vault().roles(tl72) & VaultRoles.MINIMUM_IDLE_MANAGER, VaultRoles.MINIMUM_IDLE_MANAGER);
        assertEq(vault().roles(tl72) & VaultRoles.PROFIT_UNLOCK_MANAGER, VaultRoles.PROFIT_UNLOCK_MANAGER);

        // 7431 = 7303 - 128 + 256. It cannot set max debt and can set the deposit limit.
        assertEq(7431, named - VaultRoles.MAX_DEBT_MANAGER + VaultRoles.DEPOSIT_LIMIT_MANAGER);
        assertEq(vault().roles(tl72) & VaultRoles.DEPOSIT_LIMIT_MANAGER, 0);
        assertEq(vault().roles(tl72) & VaultRoles.FORBIDDEN, 0);
        assertEq(vault().roles(tl72) & VaultRoles.EMERGENCY_MANAGER, 0);
        assertEq(vault().roles(tl72) & VaultRoles.DEBT_MANAGER, 0);
        assertEq(vault().roles(tl72) & VaultRoles.REPORTING_MANAGER, 0);

        assertEq(vault().roles(tl48), VaultRoles.DEPOSIT_LIMIT_MANAGER);
        assertEq(vault().roles(guardAddr), VaultRoles.DEBT_MANAGER);
        assertEq(vault().roles(reporterAddr), VaultRoles.REPORTING_MANAGER);
        assertEq(
            vault().roles(gmAddr), VaultRoles.EMERGENCY_MANAGER | VaultRoles.MAX_DEBT_MANAGER | VaultRoles.DEBT_MANAGER
        );
        assertEq(VaultRoles.GUARDIAN_ROLES, 8384);
        assertEq(VaultRoles.TL48_ROLES, 256);
    }

    function test_roleBitsEnforcedByVault() public {
        vm.prank(tl48);
        vm.expectRevert(bytes("not allowed"));
        vault().set_minimum_total_idle(BaseConstants.MIN_IDLE);

        vm.prank(tl72);
        vault().set_minimum_total_idle(BaseConstants.MIN_IDLE);

        vm.prank(owner);
        vm.expectRevert(bytes("not allowed"));
        vault().set_use_default_queue(true);

        vm.prank(tl72);
        vm.expectRevert(bytes("not allowed"));
        vault().set_auto_allocate(true);
    }

    function test_forbiddenAndPinnedRoles() public {
        VeriYieldRoleManager rm = VeriYieldRoleManager(rmAddr);
        vm.startPrank(tl72);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.ACCOUNTANT_MANAGER)
        );
        rm.setRole(alice, VaultRoles.ACCOUNTANT_MANAGER);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.QUEUE_MANAGER));
        rm.addRole(alice, VaultRoles.QUEUE_MANAGER);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.WITHDRAW_LIMIT_MANAGER)
        );
        rm.addRole(alice, VaultRoles.WITHDRAW_LIMIT_MANAGER);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.EMERGENCY_MANAGER)
        );
        rm.addRole(alice, VaultRoles.EMERGENCY_MANAGER);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.DEBT_MANAGER));
        rm.addRole(alice, VaultRoles.DEBT_MANAGER);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.REPORTING_MANAGER)
        );
        rm.addRole(alice, VaultRoles.REPORTING_MANAGER);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.EMERGENCY_MANAGER)
        );
        rm.removeRole(gmAddr, VaultRoles.EMERGENCY_MANAGER);
        vm.stopPrank();

        assertEq(vault().roles(gmAddr) & VaultRoles.EMERGENCY_MANAGER, VaultRoles.EMERGENCY_MANAGER);
    }

    function test_lockHasNoHandoffSurface() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        bytes[] memory calls = new bytes[](7);
        calls[0] = abi.encodeWithSignature("setPendingManagement(address)", alice);
        calls[1] = abi.encodeWithSignature("setKeeper(address)", alice);
        calls[2] = abi.encodeWithSignature("setEmergencyAdmin(address)", alice);
        calls[3] = abi.encodeWithSignature("setPerformanceFee(uint16)", uint16(1));
        calls[4] = abi.encodeWithSignature("setPerformanceFeeRecipient(address)", alice);
        calls[5] = abi.encodeWithSignature("setPaused(bool)", true);
        calls[6] = abi.encodeWithSignature("shutdownStrategy()");
        for (uint256 i = 0; i < calls.length; ++i) {
            (bool ok,) = address(lock).call(calls[i]);
            assertFalse(ok, "lock exposed a forbidden selector");
        }

        vm.prank(tl72);
        lock.setProfitMaxUnlockTime(1 days);
        assertEq(IStrategyControl(strategyAddr).profitMaxUnlockTime(), 1 days);
        vm.prank(tl72);
        lock.setProfitMaxUnlockTime(0);
    }

    function test_modulesCannotPauseOrSetFees() public {
        bytes[] memory calls = new bytes[](4);
        calls[0] = abi.encodeWithSignature("setPaused(bool)", true);
        calls[1] = abi.encodeWithSignature("setPerformanceFee(uint16)", uint16(100));
        calls[2] = abi.encodeWithSignature("setPendingManagement(address)", alice);
        calls[3] = abi.encodeWithSignature("set_auto_allocate(bool)", true);
        address[4] memory modules = [gmAddr, lockAddr, guardAddr, rmAddr];
        for (uint256 m = 0; m < modules.length; ++m) {
            for (uint256 i = 0; i < calls.length; ++i) {
                (bool ok,) = modules[m].call(calls[i]);
                assertFalse(ok);
            }
        }
        vm.prank(guardian);
        vm.expectRevert(bytes("not allowed"));
        vault().setPaused(true);
        vm.prank(owner);
        vm.expectRevert(bytes("not allowed"));
        vault().setPaused(true);
    }

    function test_timelocksAreSelfAdministered() public view {
        _adminOnlySelf(tl48);
        _adminOnlySelf(tl72);
    }

    function _adminOnlySelf(address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        bytes32 admin = tl.DEFAULT_ADMIN_ROLE();
        assertTrue(tl.hasRole(admin, timelock));
        assertFalse(tl.hasRole(admin, address(launch)));
        assertFalse(tl.hasRole(admin, owner));
        assertFalse(tl.hasRole(admin, address(0)));
    }

    function test_guardianModuleHasNoRaise() public {
        GuardianModule gm = GuardianModule(gmAddr);
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.NotLower.selector);
        gm.lowerCap(BaseConstants.DEPOSIT_CAP + 1);
        (bool ok,) = address(gm).call(abi.encodeWithSignature("raiseCap(uint256)", BaseConstants.DEPOSIT_CAP + 1));
        assertFalse(ok);
        (ok,) = address(gm).call(abi.encodeWithSignature("unpauseDeposits()"));
        assertFalse(ok);
    }
}
