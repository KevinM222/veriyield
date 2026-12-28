// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Vm} from "forge-std/Vm.sol";

import {SystemTest} from "./System.sol";
import {PostDeployAssertions} from "../src/launch/PostDeployAssertions.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";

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
            timelock72: tl72,
            expectedPerformanceFee: launch.performanceFeeBps(),
            expectedMinIdle: launch.minIdle(),
            expectedMinIdleBps: launch.minIdleBps()
        });
        new PostDeployAssertions().assertAll(system);
        GuardianModule gm = GuardianModule(gmAddr);
        assertFalse(gm.testnetMode());
        assertTrue(gm.enforceSafeThreshold());
        assertTrue(gm.requiresLooseningConfirm());
    }

    function test_thresholdSafeOwnerCanEnableTwoKey() public {
        vm.prank(owner);
        GuardianModule(gmAddr).enableTwoKeyShutdown();
        assertTrue(GuardianModule(gmAddr).twoKeyShutdown());
    }

    function test_launchRejectsEoaOwner() public {
        address eoa = makeAddr("eoa-owner");
        VeriYieldLaunch.Config memory eoaConfig = launch.defaultConfig(eoa, guardian, allocator);
        vm.expectRevert(VeriYieldLaunch.BadActors.selector);
        new VeriYieldLaunch(eoaConfig);

        ThresholdSafe weak = new ThresholdSafe(1);
        VeriYieldLaunch.Config memory weakConfig = launch.defaultConfig(address(weak), guardian, allocator);
        vm.expectRevert(VeriYieldLaunch.BadActors.selector);
        new VeriYieldLaunch(weakConfig);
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

        // Lowering is on the lock, but only TL72 may call it, and a raise is two-key.
        vm.prank(alice);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.setPerformanceFee(1);
        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.TwoKeyRequired.selector);
        lock.setPerformanceFee(BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS + 1);
        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.FeeAboveCap.selector);
        lock.setPerformanceFee(BaseConstants.MAX_PERFORMANCE_FEE_BPS + 1);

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
                // The lock now exposes setPerformanceFee for TL72 lowers. An
                // unprivileged caller still cannot use it, and the other
                // modules still have no fee selector.
                (bool ok,) = modules[m].call(calls[i]);
                assertFalse(ok);
            }
        }
        assertEq(IStrategyControl(strategyAddr).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), owner);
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

    function test_launchFeeAndIdleDefaultsAndRange() public {
        assertEq(launch.performanceFeeBps(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(launch.minIdle(), BaseConstants.MIN_IDLE);
        assertEq(launch.minIdleBps(), BaseConstants.MIN_IDLE_BPS);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(vault().minimum_total_idle(), BaseConstants.MIN_IDLE);
        assertEq(AllocatorGuard(guardAddr).minIdleBps(), BaseConstants.MIN_IDLE_BPS);

        _deployWithFee(0);
        _deployWithFee(800);
        _deployWithFee(2_500);

        VeriYieldLaunch.Config memory badFee = launch.defaultConfig(owner, guardian, allocator);
        badFee.performanceFeeBps = 2_501;
        vm.expectRevert(abi.encodeWithSelector(VeriYieldLaunch.FeeOutOfRange.selector, uint16(2_501)));
        new VeriYieldLaunch(badFee);

        VeriYieldLaunch.Config memory badIdle = launch.defaultConfig(owner, guardian, allocator);
        badIdle.minIdleBps = 10_001;
        vm.expectRevert(VeriYieldLaunch.IdleOutOfRange.selector);
        new VeriYieldLaunch(badIdle);
        assertTrue(vault().use_default_queue());

        VeriYieldLaunch.Config memory customIdle = launch.defaultConfig(owner, guardian, allocator);
        customIdle.minIdle = 5_000e6;
        customIdle.minIdleBps = 1_500;
        VeriYieldLaunch custom = _deployConfig(customIdle);
        assertEq(custom.minIdle(), 5_000e6);
        assertEq(custom.minIdleBps(), 1_500);
        assertEq(IYearnVault(custom.vault()).minimum_total_idle(), 5_000e6);
        assertEq(AllocatorGuard(custom.allocatorGuard()).minIdleBps(), 1_500);
    }

    function test_bootstrapMinIdleBpsEmitsMinIdleBpsSet() public {
        VeriYieldLaunch.Config memory config = launch.defaultConfig(owner, guardian, allocator);
        config.minIdleBps = 1_500;
        vm.recordLogs();
        VeriYieldLaunch deployed = _deployConfig(config);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256("MinIdleBpsSet(uint256)");
        bool saw;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter != deployed.allocatorGuard() || logs[i].topics[0] != topic) continue;
            assertEq(abi.decode(logs[i].data, (uint256)), 1_500);
            saw = true;
        }
        assertTrue(saw, "MinIdleBpsSet missing");
    }

    function _deployWithFee(uint16 fee) internal {
        VeriYieldLaunch.Config memory config = launch.defaultConfig(owner, guardian, allocator);
        config.performanceFeeBps = fee;
        VeriYieldLaunch deployed = _deployConfig(config);
        assertEq(deployed.performanceFeeBps(), fee);
        assertEq(IStrategyControl(deployed.strategy()).performanceFee(), fee);
        assertEq(deployed.minIdle(), BaseConstants.MIN_IDLE);
        assertEq(deployed.minIdleBps(), BaseConstants.MIN_IDLE_BPS);
    }

    function _deployConfig(VeriYieldLaunch.Config memory config) internal returns (VeriYieldLaunch deployed) {
        uint64 nonce = vm.getNonce(address(this));
        address predicted = vm.computeCreateAddress(address(this), nonce);
        mintUsdc(predicted, BaseConstants.SEED);
        deployed = new VeriYieldLaunch(config);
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
