// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {VeriYieldAaveV3Lender} from "../src/VeriYieldAaveV3Lender.sol";

/// @notice Carryover from PR #179: expired recipient replacement, and
/// emergencyWithdraw when the requested amount exceeds the Aave balance.
contract Carryover179Test is SystemTest {
    function test_expiredRecipientProposalCanBeReplaced() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        ThresholdSafe first = new ThresholdSafe(2);
        ThresholdSafe second = new ThresholdSafe(2);

        vm.prank(tl72);
        lock.proposeFeeRecipient(address(first));
        vm.warp(block.timestamp + BaseConstants.FEE_CHANGE_TTL + 1);

        vm.prank(guardian);
        lock.confirmFeeRecipient(address(second));
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), owner);
        (uint64 expiry, address pending,, bool guardianApproved,) = lock.pendingRecipient();
        assertEq(pending, address(second));
        assertTrue(guardianApproved);
        assertGt(expiry, block.timestamp);

        vm.prank(tl72);
        lock.proposeFeeRecipient(address(second));
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), address(second));
    }

    function test_emergencyWithdrawAboveAaveBalanceRevertsShortfall() public {
        unpause();
        deposit(alice, 1_000e6);
        allocate(200e6);

        uint256 supplied = IERC20(BaseConstants.AUSDC).balanceOf(strategyAddr);
        assertGt(supplied, 0);

        vm.prank(guardian);
        GuardianModule(gmAddr).shutdownStrategy(strategyAddr);

        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldAaveV3Lender.Shortfall.selector, supplied + 1_000e6, supplied));
        GuardianModule(gmAddr).emergencyWithdraw(strategyAddr, supplied + 1_000e6);
        assertEq(IERC20(BaseConstants.AUSDC).balanceOf(strategyAddr), supplied);
    }
}
