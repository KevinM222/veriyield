// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {Reporter} from "../src/Reporter.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";

contract M4ForkTest is SystemTest {
    function test_mainnetProfileRequiresTheRealSequencerFeed() public {
        vm.expectRevert(abi.encodeWithSelector(TestnetSequencerBypass.MainnetBlocked.selector, BaseConstants.CHAIN_ID));
        new TestnetSequencerBypass();

        vm.expectRevert(OracleDepositHook.TestnetOnMainnet.selector);
        new OracleDepositHook(vaultAddr, gmAddr, tl48, address(0xB0B), address(0xB0B), 0, true, true);

        OracleDepositHook pinned =
            new OracleDepositHook(vaultAddr, gmAddr, tl48, address(0xB0B), address(0xB0B), 0, true, false);
        assertEq(address(pinned.sequencerFeed()), BaseConstants.SEQUENCER_FEED);
        assertEq(address(pinned.priceFeed()), BaseConstants.USDC_USD_FEED);
        assertFalse(pinned.TESTNET_PROFILE());

        OracleDepositHook live = OracleDepositHook(hookAddr);
        assertEq(address(live.sequencerFeed()), BaseConstants.SEQUENCER_FEED);

        unpause();
        _mockPrice();
        assertGt(live.available_deposit_limit(alice), 0);

        vm.mockCall(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(0), block.timestamp - 2 hours, uint256(0), uint80(1))
        );
        assertEq(live.available_deposit_limit(alice), 0);

        vm.mockCall(
            address(0xB0B),
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(0), block.timestamp - 2 hours, block.timestamp, uint80(1))
        );
        assertEq(live.available_deposit_limit(alice), 0, "a stand-in feed is not read");
        vm.clearMockedCalls();
    }

    function test_timelockBitsCannotBeCopiedAndBuyDebtIsNotGranted() public {
        VeriYieldRoleManager rm = VeriYieldRoleManager(rmAddr);
        vm.startPrank(tl72);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.FORCE_REVOKE_MANAGER)
        );
        rm.addRole(alice, VaultRoles.FORCE_REVOKE_MANAGER);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.DEBT_PURCHASER));
        rm.addRole(tl72, VaultRoles.DEBT_PURCHASER);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.DEPOSIT_LIMIT_MANAGER)
        );
        rm.addRole(alice, VaultRoles.DEPOSIT_LIMIT_MANAGER);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.MAX_DEBT_MANAGER)
        );
        rm.addRole(alice, VaultRoles.MAX_DEBT_MANAGER);
        vm.stopPrank();
        assertEq(vault().roles(tl72) & VaultRoles.DEBT_PURCHASER, 0);
        assertEq(vault().roles(gmAddr) & VaultRoles.MAX_DEBT_MANAGER, VaultRoles.MAX_DEBT_MANAGER);
    }

    function test_guardianCannotCancelProtectedOps() public {
        GuardianModule gm = GuardianModule(gmAddr);
        TimelockController tl = TimelockController(payable(tl72));
        bytes memory data = abi.encodeCall(GuardianModule.setGuardian, (makeAddr("next-guardian")));
        bytes32 salt = bytes32(uint256(7));
        vm.prank(owner);
        tl.schedule(gmAddr, 0, data, bytes32(0), salt, 72 hours);

        vm.prank(guardian);
        vm.expectRevert(GuardianModule.ProtectedOp.selector);
        gm.cancelTimelockOp(address(tl), gmAddr, 0, data, bytes32(0), salt);

        bytes32 id = tl.hashOperation(gmAddr, 0, data, bytes32(0), salt);
        vm.prank(owner);
        tl.cancel(id);
    }

    function test_pauseBudgetIsFourteenDays() public {
        GuardianModule gm = GuardianModule(gmAddr);
        OracleDepositHook hook = OracleDepositHook(hookAddr);
        vm.prank(guardian);
        gm.pauseDeposits();
        assertEq(hook.pauseUsed(), 14 days);
        vm.warp(block.timestamp + 1);
        vm.prank(guardian);
        vm.expectRevert(OracleDepositHook.PauseBudget.selector);
        gm.pauseDeposits();
    }

    function test_lossReportBypassesCooldownAndApprovalIsCleared() public {
        unpause();
        deposit(alice, 20_000e6);
        allocate(2_000e6);
        assertEq(IERC20(BaseConstants.USDC).allowance(strategyAddr, BaseConstants.AAVE_POOL), 0);

        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);

        uint256 aBal = IERC20(BaseConstants.AUSDC).balanceOf(strategyAddr);
        vm.prank(strategyAddr);
        IERC20(BaseConstants.AUSDC).transfer(makeAddr("haircut"), aBal / 2);

        vm.warp(block.timestamp + 1 hours);
        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        assertLt(vault().pricePerShare(), 1e6);
    }

    function test_illiquidAaveLeavesIdleForTheFirstWithdrawer() public {
        unpause();
        deposit(alice, 20_000e6);
        allocate(2_000e6);
        uint256 idleBefore = vault().totalIdle();

        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getVirtualUnderlyingBalance(address)", BaseConstants.USDC),
            abi.encode(uint128(0))
        );
        vm.mockCall(
            BaseConstants.USDC,
            abi.encodeWithSignature("balanceOf(address)", BaseConstants.AUSDC),
            abi.encode(uint256(0))
        );

        uint256 small = 100e6;
        vm.prank(alice);
        vault().withdraw(small, alice, alice, 5);
        assertEq(vault().totalIdle(), idleBefore - small);

        uint256 tooMuch = vault().totalIdle() + 1;
        vm.prank(alice);
        vm.expectRevert(bytes("insufficient assets in vault"));
        vault().withdraw(tooMuch, alice, alice, 0);
    }

    function test_updateDelayCannotGoUnderTheFloor() public {
        TimelockController tl = TimelockController(payable(tl72));
        bytes memory data = abi.encodeCall(VeriYieldTimelock.updateDelay, (1 hours));
        vm.prank(owner);
        tl.schedule(address(tl), 0, data, bytes32(0), bytes32(0), 72 hours);
        vm.warp(block.timestamp + 72 hours);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldTimelock.DelayBelowFloor.selector, 1 hours, 72 hours));
        tl.execute(address(tl), 0, data, bytes32(0), bytes32(0));
    }

    function _mockPrice() internal {
        vm.mockCall(
            BaseConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(BaseConstants.DEPEG_MIN), block.timestamp, block.timestamp, uint80(1))
        );
        vm.mockCall(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(0), block.timestamp - 2 hours, block.timestamp, uint80(1))
        );
    }
}
