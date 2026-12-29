// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {IYearnVaultFactory} from "../src/interfaces/IYearnVault.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {Reporter} from "../src/Reporter.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {YearnFork} from "./YearnFork.sol";
import {YearnHarness} from "./YearnHarness.sol";
import {MockYieldStrategy} from "./mocks/YearnMocks.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";

interface IStrategyShares {
    function balanceOf(address account) external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function totalAssets() external view returns (uint256);
    function lastTotalAssets() external view returns (uint256);
}

/// @notice Launch fee, cap, two-key raises, Safe recipient, and profit mint.
contract FeeTest is SystemTest {
    uint256 internal constant DEPOSIT = 20_000e6;

    function test_launchFeeRecipientAndCap() public view {
        IStrategyControl strategy = IStrategyControl(strategyAddr);
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        assertEq(strategy.performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(strategy.performanceFeeRecipient(), owner);
        assertEq(lock.MAX_PERFORMANCE_FEE_BPS(), 2_500);
        assertEq(vault().accountant(), address(0));
        assertTrue(lock.isSafeRecipient(owner));
        assertEq(VaultRoles.FORBIDDEN & VaultRoles.ACCOUNTANT_MANAGER, VaultRoles.ACCOUNTANT_MANAGER);
    }

    function test_profitReportMintsFeeSharesToTheSafe() public {
        unpause();
        deposit(alice, DEPOSIT);
        allocate(4_000e6);
        vm.warp(block.timestamp + 20 days);

        uint256 before = IStrategyShares(strategyAddr).balanceOf(owner);
        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        uint256 minted = IStrategyShares(strategyAddr).balanceOf(owner) - before;
        assertGt(minted, 0, "fee shares");
        uint256 feeAssets = IStrategyShares(strategyAddr).convertToAssets(minted);
        assertGt(feeAssets, 0);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 800);
        (uint16 protocolBps,) = IYearnVaultFactory(BaseConstants.VAULT_FACTORY).protocol_fee_config();
        assertEq(protocolBps, 0);
    }

    function test_protocolShareIsHalfOfThePerformanceFeeAtFiftyPercent() public {
        IYearnVaultFactory factory = IYearnVaultFactory(BaseConstants.VAULT_FACTORY);
        address yearnRecipient = makeAddr("yearn-protocol");
        vm.startPrank(BaseConstants.FACTORY_GOVERNANCE);
        factory.set_protocol_fee_recipient(yearnRecipient);
        factory.set_protocol_fee_bps(5_000);
        vm.stopPrank();

        unpause();
        deposit(alice, DEPOSIT);
        allocate(4_000e6);
        vm.warp(block.timestamp + 20 days);

        uint256 ownerBefore = IStrategyShares(strategyAddr).balanceOf(owner);
        uint256 yearnBefore = IStrategyShares(strategyAddr).balanceOf(yearnRecipient);
        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        uint256 ownerMint = IStrategyShares(strategyAddr).balanceOf(owner) - ownerBefore;
        uint256 yearnMint = IStrategyShares(strategyAddr).balanceOf(yearnRecipient) - yearnBefore;
        assertGt(ownerMint, 0);
        assertGt(yearnMint, 0);
        assertApproxEqAbs(ownerMint, yearnMint, 2);
    }

    function test_raiseNeedsTimelockAndGuardian() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        uint16 next = 900;

        vm.prank(guardian);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.proposePerformanceFee(next);

        vm.prank(owner);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.proposePerformanceFee(next);

        vm.prank(tl72);
        lock.proposePerformanceFee(next);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 800);

        vm.prank(alice);
        vm.expectRevert(StrategyManagerLock.NotGuardian.selector);
        lock.confirmPerformanceFee(next);

        vm.prank(guardian);
        lock.confirmPerformanceFee(next);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), next);
    }

    function test_guardianConfirmFirstThenTimelockRaises() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        vm.prank(guardian);
        lock.confirmPerformanceFee(1_000);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 800);
        vm.prank(tl72);
        lock.proposePerformanceFee(1_000);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 1_000);
    }

    function test_timelockAloneLowersAndCannotRaiseOrExceedCap() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        vm.prank(tl72);
        lock.setPerformanceFee(400);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 400);

        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.TwoKeyRequired.selector);
        lock.setPerformanceFee(500);

        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.FeeAboveCap.selector);
        lock.proposePerformanceFee(2_501);

        vm.prank(tl72);
        lock.proposePerformanceFee(2_500);
        vm.prank(guardian);
        lock.confirmPerformanceFee(2_500);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 2_500);
    }

    function test_guardianAloneCanOnlyZero() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        vm.prank(guardian);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.setPerformanceFee(0);

        ThresholdSafe other = new ThresholdSafe(2);
        vm.prank(guardian);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.proposeFeeRecipient(address(other));

        vm.prank(gmAddr);
        lock.zeroPerformanceFee();
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 0);

        vm.prank(guardian);
        vm.expectRevert(StrategyManagerLock.NoChange.selector);
        lock.zeroPerformanceFee();
    }

    function test_recipientChangeNeedsTwoKeysAndASafe() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        ThresholdSafe next = new ThresholdSafe(2);
        ThresholdSafe weak = new ThresholdSafe(1);

        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.NotSafe.selector);
        lock.proposeFeeRecipient(alice);

        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.NotSafe.selector);
        lock.proposeFeeRecipient(address(weak));

        vm.prank(guardian);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.proposeFeeRecipient(address(next));

        vm.prank(tl72);
        lock.proposeFeeRecipient(address(next));
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), owner);
        vm.prank(guardian);
        lock.confirmFeeRecipient(address(next));
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), address(next));
        assertTrue(lock.isSafeRecipient(address(next)));
    }

    function test_timelockPathThroughTheRealDelay() public {
        TimelockController tl = TimelockController(payable(tl72));
        bytes memory data = abi.encodeCall(StrategyManagerLock.setPerformanceFee, (uint16(100)));
        bytes32 salt = keccak256("fee-lower");
        vm.prank(owner);
        tl.schedule(lockAddr, 0, data, bytes32(0), salt, 72 hours);
        vm.warp(block.timestamp + 72 hours);
        vm.prank(owner);
        tl.execute(lockAddr, 0, data, bytes32(0), salt);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 100);
    }

    function test_expiredRaiseCannotConfirm() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        vm.prank(tl72);
        lock.proposePerformanceFee(900);
        vm.warp(block.timestamp + BaseConstants.FEE_CHANGE_TTL + 1);
        // The expired round is replaced. One key does not finish the old raise.
        vm.prank(guardian);
        lock.confirmPerformanceFee(900);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 800);
        (uint64 expiry, uint16 pending,, bool guardianApproved,) = lock.pendingFee();
        assertEq(pending, 900);
        assertTrue(guardianApproved);
        assertGt(expiry, block.timestamp);
        vm.prank(tl72);
        lock.proposePerformanceFee(900);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 900);
    }

    function test_loweringFeeClearsAPendingRaise() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        vm.prank(tl72);
        lock.proposePerformanceFee(1_000);
        (uint64 expiryBefore,,,,) = lock.pendingFee();
        assertGt(expiryBefore, 0);

        vm.prank(tl72);
        lock.setPerformanceFee(400);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 400);
        (uint64 expiryAfter, uint16 pending,,,) = lock.pendingFee();
        assertEq(expiryAfter, 0);
        assertEq(pending, 0);

        // A surviving pending raise would let this confirm finish 1,000.
        vm.prank(guardian);
        lock.confirmPerformanceFee(1_000);
        assertEq(IStrategyControl(strategyAddr).performanceFee(), 400);
        (, uint16 pendingAfter,, bool guardianApproved,) = lock.pendingFee();
        assertEq(pendingAfter, 1_000);
        assertTrue(guardianApproved);
    }

    function test_recipientMismatchIsNotASafeError() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        ThresholdSafe first = new ThresholdSafe(2);
        ThresholdSafe second = new ThresholdSafe(2);
        vm.prank(tl72);
        lock.proposeFeeRecipient(address(first));
        vm.prank(guardian);
        vm.expectRevert(StrategyManagerLock.ProposalMismatch.selector);
        lock.confirmFeeRecipient(address(second));
    }

    function test_nothingElseMovesWhenTheFeeChanges() public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        address recipient = IStrategyControl(strategyAddr).performanceFeeRecipient();
        address management = IStrategyControl(strategyAddr).management();
        address keeper = IStrategyControl(strategyAddr).keeper();
        vm.prank(tl72);
        lock.setPerformanceFee(100);
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), recipient);
        assertEq(IStrategyControl(strategyAddr).management(), management);
        assertEq(IStrategyControl(strategyAddr).keeper(), keeper);
        assertEq(vault().accountant(), address(0));
        assertEq(IStrategyControl(strategyAddr).profitMaxUnlockTime(), 0);
    }
}

/// @notice Loss reports mint no fee shares. Uses the harness mock strategy so
/// a loss can be forced without waiting on Aave.
contract FeeLossTest is YearnFork {
    function setUp() public {
        _fork();
    }

    function test_noFeeSharesOnALossReport() public {
        if (address(harness) == address(0)) return;
        IYearnVault vault = IYearnVault(harness.vault());
        address strategy = harness.strategy();
        address recipient = harness.ownerSafe();
        address user = alice;

        harness.usdc().mint(user, 5_000e6);
        vm.startPrank(user);
        harness.usdc().approve(address(vault), 5_000e6);
        vault.deposit(5_000e6, user);
        vm.stopPrank();

        address guard = harness.allocatorGuard();
        vm.prank(harness.allocator());
        AllocatorGuard(guard).setTargetDebt(strategy, 1_000e6, BaseConstants.MAX_LOSS_BPS);

        harness.usdc().mint(strategy, 100e6);
        vm.warp(block.timestamp + BaseConstants.REPORT_INTERVAL);
        _freshFeeds();
        Reporter(harness.reporter()).reportStrategy(strategy);
        uint256 afterProfit = IERC20(strategy).balanceOf(recipient);
        assertGt(afterProfit, 0, "profit should mint fee shares");

        uint256 held = harness.usdc().balanceOf(strategy);
        MockYieldStrategy(strategy).realizeLoss(held / 5);
        vm.warp(block.timestamp + BaseConstants.REPORT_INTERVAL);
        _freshFeeds();
        Reporter(harness.reporter()).reportStrategy(strategy);
        assertEq(IERC20(strategy).balanceOf(recipient), afterProfit, "loss report minted fees");
    }

    function test_feeOnRecoveryAfterALoss() public {
        if (address(harness) == address(0)) return;
        IYearnVault vault = IYearnVault(harness.vault());
        address strategy = harness.strategy();
        address recipient = harness.ownerSafe();

        harness.usdc().mint(alice, 5_000e6);
        vm.startPrank(alice);
        harness.usdc().approve(address(vault), 5_000e6);
        vault.deposit(5_000e6, alice);
        vm.stopPrank();
        address guard = harness.allocatorGuard();
        vm.prank(harness.allocator());
        AllocatorGuard(guard).setTargetDebt(strategy, 1_000e6, BaseConstants.MAX_LOSS_BPS);

        uint256 held = harness.usdc().balanceOf(strategy);
        MockYieldStrategy(strategy).realizeLoss(held / 10);
        vm.warp(block.timestamp + BaseConstants.REPORT_INTERVAL);
        _freshFeeds();
        Reporter(harness.reporter()).reportStrategy(strategy);
        uint256 afterLoss = IERC20(strategy).balanceOf(recipient);

        harness.usdc().mint(strategy, 50e6);
        vm.warp(block.timestamp + BaseConstants.REPORT_INTERVAL);
        _freshFeeds();
        Reporter(harness.reporter()).reportStrategy(strategy);
        assertGt(IERC20(strategy).balanceOf(recipient), afterLoss, "recovery is charged");
    }
}

/// @dev Fuzz the cap and the Safe recipient check. No fork required for the
/// recipient helper; the fee cap uses the launched lock.
contract FeeFuzzTest is SystemTest {
    function testFuzz_feeNeverExceedsCap(uint16 fee) public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        fee = uint16(bound(fee, 0, 10_000));
        if (fee > BaseConstants.MAX_PERFORMANCE_FEE_BPS) {
            vm.prank(tl72);
            vm.expectRevert(StrategyManagerLock.FeeAboveCap.selector);
            lock.proposePerformanceFee(fee);
            vm.prank(tl72);
            vm.expectRevert(StrategyManagerLock.FeeAboveCap.selector);
            lock.setPerformanceFee(fee);
        }
        assertLe(IStrategyControl(strategyAddr).performanceFee(), BaseConstants.MAX_PERFORMANCE_FEE_BPS);
    }

    function testFuzz_nonSafeRecipientRejected(address recipient) public {
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        vm.assume(recipient != owner);
        if (lock.isSafeRecipient(recipient)) return;
        vm.prank(tl72);
        vm.expectRevert(StrategyManagerLock.NotSafe.selector);
        lock.proposeFeeRecipient(recipient);
        assertEq(IStrategyControl(strategyAddr).performanceFeeRecipient(), owner);
    }
}
