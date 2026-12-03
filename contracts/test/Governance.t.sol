// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";

contract AssetOnly {
    function asset() external pure returns (address) {
        return BaseConstants.USDC;
    }
}

contract GovernanceTest is SystemTest {
    function test_guardianDeRiskAndTwoKeyShutdown() public {
        unpause();
        deposit(alice, 20_000e6);
        allocate(2_000e6);

        GuardianModule gm = GuardianModule(gmAddr);
        OracleDepositHook hook = OracleDepositHook(hookAddr);

        vm.prank(guardian);
        gm.pauseDeposits();
        assertEq(hook.available_deposit_limit(alice), 0);
        uint256 maxOut = vault().maxWithdraw(alice);
        assertGt(maxOut, 0);
        vm.prank(alice);
        vault().withdraw(100e6, alice, alice, 5);

        vm.warp(block.timestamp + 14 days + 1);
        // Oracle is stale after the warp; refresh it before expecting deposits.
        _mockFeeds(int256(BaseConstants.DEPEG_MIN), block.timestamp, 0, block.timestamp - 2 hours);
        assertGt(hook.available_deposit_limit(alice), 0);

        vm.prank(guardian);
        gm.lowerCap(30_000e6);
        assertEq(hook.cap(), 30_000e6);
        vm.prank(guardian);
        gm.lowerMaxDebt(strategyAddr, 1_000e6);
        assertEq(vault().strategies(strategyAddr).max_debt, 1_000e6);

        vm.prank(guardian);
        gm.deallocate(strategyAddr, 0, 10);
        assertEq(vault().strategies(strategyAddr).current_debt, 0);

        vm.prank(alice);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.shutdownVault();

        vm.prank(guardian);
        gm.shutdownStrategy(strategyAddr);
        assertTrue(IStrategyControl(strategyAddr).isShutdown());
        vm.prank(guardian);
        gm.emergencyWithdraw(strategyAddr, 1);

        vm.prank(guardian);
        gm.shutdownVault();
        assertTrue(vault().isShutdown());
        assertGt(vault().maxRedeem(alice), 0);

        pretendSafeOwner();
        vm.prank(owner);
        gm.enableTwoKeyShutdown();
        assertTrue(gm.twoKeyShutdown());
        vm.prank(owner);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        gm.enableTwoKeyShutdown();
        (bool ok,) = address(gm).call(abi.encodeWithSignature("disableTwoKeyShutdown()"));
        assertFalse(ok);
    }

    function test_twoKeyRequiredBeforeShutdownAndCapRaise() public {
        GuardianModule gm = GuardianModule(gmAddr);
        OracleDepositHook hook = OracleDepositHook(hookAddr);

        vm.prank(tl48);
        vm.expectRevert(OracleDepositHook.TwoKeyRequired.selector);
        hook.raiseCap(BaseConstants.DEPOSIT_CAP + 1);

        vm.prank(guardian);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.enableTwoKeyShutdown();
        pretendSafeOwner();
        vm.prank(owner);
        gm.enableTwoKeyShutdown();

        vm.prank(guardian);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        gm.shutdownVault();

        vm.prank(guardian);
        gm.proposeShutdown();
        vm.prank(alice);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.confirmShutdown();
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(owner);
        vm.expectRevert(GuardianModule.NoProposal.selector);
        gm.confirmShutdown();

        vm.prank(guardian);
        gm.proposeShutdown();
        vm.prank(owner);
        gm.confirmShutdown();
        assertTrue(vault().isShutdown());
        assertTrue(gm.shutdownConfirmed());
        assertLe(gm.confirmedAt(), gm.confirmedExpiry());
        assertGe(gm.shutdownAt(), gm.twoKeyEnabledAt());
    }

    function test_timelockDelayAndCancel() public {
        TimelockController tl = TimelockController(payable(tl72));
        bytes memory data = abi.encodeCall(vault().set_minimum_total_idle, (9_000e6));
        bytes32 salt = bytes32(uint256(1));
        bytes32 id = tl.hashOperation(vaultAddr, 0, data, bytes32(0), salt);

        vm.prank(alice);
        vm.expectRevert();
        tl.schedule(vaultAddr, 0, data, bytes32(0), salt, 72 hours);

        vm.prank(owner);
        tl.schedule(vaultAddr, 0, data, bytes32(0), salt, 72 hours);
        vm.prank(owner);
        vm.expectRevert();
        tl.execute(vaultAddr, 0, data, bytes32(0), salt);

        vm.prank(guardian);
        GuardianModule(gmAddr).cancelTimelockOp(address(tl), vaultAddr, 0, data, bytes32(0), salt);
        vm.warp(block.timestamp + 72 hours + 1);
        vm.prank(owner);
        vm.expectRevert();
        tl.execute(vaultAddr, 0, data, bytes32(0), salt);

        bytes memory delayData = abi.encodeCall(tl.updateDelay, (72 hours + 1));
        vm.prank(owner);
        vm.expectRevert();
        tl.updateDelay(1);
        vm.prank(owner);
        tl.schedule(address(tl), 0, delayData, bytes32(0), bytes32(0), 72 hours);
        vm.warp(block.timestamp + 72 hours);
        vm.prank(owner);
        tl.execute(address(tl), 0, delayData, bytes32(0), bytes32(0));
        assertEq(tl.getMinDelay(), 72 hours + 1);
    }

    function test_unpauseAndHookReplacementStayOnTl48() public {
        OracleDepositHook hook = OracleDepositHook(hookAddr);
        assertEq(hook.available_deposit_limit(alice), 0);
        vm.prank(guardian);
        vm.expectRevert(OracleDepositHook.NotTimelock.selector);
        hook.unpauseDeposits();
        unpause();
        assertGt(hook.available_deposit_limit(alice), 0);

        vm.prank(tl72);
        vm.expectRevert(bytes("not allowed"));
        vault().set_deposit_hook(address(0), true);
    }

    function test_maliciousStrategyNeedsTimelockAndIsNotAllocated() public {
        AssetOnly fake = new AssetOnly();
        vm.prank(alice);
        vm.expectRevert(bytes("not allowed"));
        vault().add_strategy(address(fake), true);

        vm.prank(tl72);
        vault().add_strategy(address(fake), true);
        assertEq(vault().get_default_queue().length, 2);

        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.NotApproved.selector);
        AllocatorGuard(guardAddr).setTargetDebt(address(fake), 1, 0);

        vm.prank(tl72);
        vault().revoke_strategy(address(fake));
        assertEq(vault().get_default_queue().length, 1);
        assertEq(vault().get_default_queue()[0], strategyAddr);
    }

    function test_oracleGatesDepositsOnly() public {
        unpause();
        deposit(alice, 1_000e6);
        OracleDepositHook hook = OracleDepositHook(hookAddr);

        _mockFeeds(97_000_000, block.timestamp, 0, block.timestamp - 2 hours);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(103_000_000, block.timestamp, 0, block.timestamp - 2 hours);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(int256(BaseConstants.DEPEG_MIN), block.timestamp, 0, block.timestamp - 2 hours);
        assertGt(hook.available_deposit_limit(alice), 0);
        _mockFeeds(int256(BaseConstants.DEPEG_MAX), block.timestamp, 0, block.timestamp - 2 hours);
        assertGt(hook.available_deposit_limit(alice), 0);

        _mockFeeds(100_000_000, block.timestamp - 90_001, 0, block.timestamp - 2 hours);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(100_000_000, block.timestamp - 90_000, 0, block.timestamp - 2 hours);
        assertGt(hook.available_deposit_limit(alice), 0);
        _mockFeeds(0, block.timestamp, 0, block.timestamp - 2 hours);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(100_000_000, 0, 0, block.timestamp - 2 hours);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(100_000_000, block.timestamp + 10, 0, block.timestamp - 2 hours);
        assertEq(hook.available_deposit_limit(alice), 0);

        vm.mockCallRevert(
            BaseConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encodeWithSignature("Error(string)", "down")
        );
        assertEq(hook.available_deposit_limit(alice), 0);
        vm.clearMockedCalls();

        _mockFeeds(100_000_000, block.timestamp, 1, block.timestamp);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(100_000_000, block.timestamp, 0, block.timestamp - 3_600);
        assertEq(hook.available_deposit_limit(alice), 0);
        _mockFeeds(100_000_000, block.timestamp, 0, block.timestamp - 3_601);
        assertGt(hook.available_deposit_limit(alice), 0);

        vm.mockCallRevert(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encodeWithSignature("Error(string)", "down")
        );
        assertEq(hook.available_deposit_limit(alice), 0);

        uint256 before = vault().maxWithdraw(alice);
        assertGt(before, 0);
        vm.prank(alice);
        vault().withdraw(before, alice, alice, 5);

        hook.post_deposit(alice, alice, 1, 1);
        vm.prank(alice);
        hook.post_deposit(address(0), address(0), 0, 0);
    }

    function test_withdrawalPathsP1ThroughP14Revert() public {
        // P1 vault pause, P2 withdraw hook, P3 queue flag, P4 strategy pause.
        address[5] memory actors = [owner, guardian, allocator, tl48, tl72];
        for (uint256 i = 0; i < actors.length; ++i) {
            vm.prank(actors[i]);
            vm.expectRevert(bytes("not allowed"));
            vault().setPaused(true);
            vm.prank(actors[i]);
            vm.expectRevert(bytes("not allowed"));
            vault().set_withdraw_hook(alice);
            vm.prank(actors[i]);
            vm.expectRevert(bytes("not allowed"));
            vault().set_use_default_queue(true);
            vm.prank(actors[i]);
            (bool paused,) = strategyAddr.call(abi.encodeWithSignature("setPaused(bool)", true));
            assertFalse(paused);
        }

        // P5-P6 management handoff and admin swap are not on the lock.
        (bool ok,) = lockAddr.call(abi.encodeWithSignature("setPendingManagement(address)", alice));
        assertFalse(ok);
        (ok,) = lockAddr.call(abi.encodeWithSignature("setKeeper(address)", alice));
        assertFalse(ok);
        (ok,) = lockAddr.call(abi.encodeWithSignature("setEmergencyAdmin(address)", alice));
        assertFalse(ok);

        // P7-P8 no ownership or role-manager transfer.
        (ok,) = rmAddr.call(abi.encodeWithSignature("transferOwnership(address)", alice));
        assertFalse(ok);
        vm.prank(tl72);
        vm.expectRevert();
        vault().transfer_role_manager(alice);

        // P9-P10 pinned roles.
        VeriYieldRoleManager rm = VeriYieldRoleManager(rmAddr);
        vm.prank(tl72);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.EMERGENCY_MANAGER)
        );
        rm.addRole(alice, VaultRoles.EMERGENCY_MANAGER);
        vm.prank(tl72);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.DEBT_MANAGER));
        rm.addRole(alice, VaultRoles.DEBT_MANAGER);

        // P13 lowering idle is timelocked: the owner cannot do it directly.
        vm.prank(owner);
        vm.expectRevert(bytes("not allowed"));
        vault().set_minimum_total_idle(0);

        // P14 direct delay change is not available to the owner.
        vm.prank(owner);
        vm.expectRevert();
        TimelockController(payable(tl48)).updateDelay(1 hours);
    }

    function _mockFeeds(int256 price, uint256 updatedAt, int256 sequencer, uint256 startedAt) internal {
        vm.mockCall(
            BaseConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), price, updatedAt, updatedAt, uint80(1))
        );
        vm.mockCall(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), sequencer, startedAt, block.timestamp, uint80(1))
        );
    }
}
