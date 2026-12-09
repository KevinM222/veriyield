// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {Reporter} from "../src/Reporter.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {PpsCheckpoint} from "../src/lens/PpsCheckpoint.sol";
import {VaultLens} from "../src/lens/VaultLens.sol";
import {TestnetMigrator} from "../src/testnet/TestnetMigrator.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {DeployVaultLens} from "../script/DeployVaultLens.s.sol";
import {MockAggregator, MockUSDC} from "./mocks/YearnMocks.sol";

contract MockLender {
    address public immutable vault;
    IERC20 public immutable asset;
    uint256 public held;
    uint256 public extra;

    constructor(address vault_, address asset_) {
        vault = vault_;
        asset = IERC20(asset_);
    }

    function setExtra(uint256 next) external {
        extra = next;
    }

    function deposit(uint256 amount, address receiver) external returns (uint256) {
        require(msg.sender == vault && receiver == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), amount);
        held += amount;
        return amount;
    }

    function withdraw(uint256 amount, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        if (amount > held) amount = held;
        held -= amount;
        if (amount > 0) asset.transfer(receiver, amount);
        return amount;
    }

    function estimatedAssets() external view returns (uint256) {
        return held + extra;
    }

    function report() external pure returns (uint256, uint256) {
        return (0, 0);
    }
}

contract SettableVault {
    uint256 public pps = 1e6;
    uint8 public dec = 6;

    function setPps(uint256 next) external {
        pps = next;
    }

    function setDecimals(uint8 next) external {
        dec = next;
    }

    function pricePerShare() external view returns (uint256) {
        return pps;
    }

    function decimals() external view returns (uint8) {
        return dec;
    }
}

/// @dev Yearn-shaped unlock getters. The lens reports them and does not turn them into an APY.
contract UnlockVault {
    function asset() external pure returns (address) {
        return address(1);
    }

    function totalAssets() external pure returns (uint256) {
        return 100e6;
    }

    function totalSupply() external pure returns (uint256) {
        return 100e6;
    }

    function pricePerShare() external pure returns (uint256) {
        return 1e6;
    }

    function decimals() external pure returns (uint8) {
        return 6;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return 1;
    }

    function profitUnlockingRate() external pure returns (uint256) {
        return 123;
    }

    function fullProfitUnlockDate() external pure returns (uint256) {
        return 456;
    }

    function profitMaxUnlockTime() external pure returns (uint256) {
        return 5 days;
    }
}

contract HogVault {
    function totalAssets() external pure returns (uint256) {
        uint256 n = 1;
        while (n != 0) n += 1;
        return n;
    }
}

contract HogStrategyVault {
    function asset() external pure returns (address) {
        return address(1);
    }

    function totalAssets() external pure returns (uint256) {
        return 100e6;
    }

    function totalSupply() external pure returns (uint256) {
        return 100e6;
    }

    function pricePerShare() external pure returns (uint256) {
        return 1e6;
    }

    function decimals() external pure returns (uint8) {
        return 6;
    }

    function totalIdle() external pure returns (uint256) {
        return 100e6;
    }

    function totalDebt() external pure returns (uint256) {
        return 0;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return 1;
    }

    function strategy() external pure returns (address) {
        return address(0xBEEF);
    }

    function strategies(address) external pure returns (uint256, uint256, uint256, uint256) {
        uint256 n = 1;
        while (n != 0) n += 1;
        return (n, 0, 0, 0);
    }
}

contract BrokenVault {
    function asset() external pure returns (address) {
        return address(1);
    }

    function totalAssets() external pure returns (uint256) {
        return 100e6;
    }

    function totalSupply() external pure returns (uint256) {
        return 100e6;
    }

    function pricePerShare() external pure returns (uint256) {
        return 1e6;
    }

    function decimals() external pure returns (uint8) {
        return 6;
    }

    function totalIdle() external pure returns (uint256) {
        return 100e6;
    }

    function totalDebt() external pure returns (uint256) {
        return 0;
    }

    function minimum_total_idle() external pure returns (uint256) {
        return 0;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return 1;
    }

    function strategy() external pure returns (address) {
        return address(0xBEEF);
    }

    function get_default_queue() external pure returns (address[] memory) {
        revert("queue");
    }

    function strategies(address) external pure returns (uint256, uint256, uint256, uint256) {
        revert("broken");
    }
}

contract DownSequencer {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 1, block.timestamp - 2 hours, block.timestamp, 1);
    }
}

contract ApyMathTest is Test {
    VaultLens internal lens;

    function setUp() public {
        lens = new VaultLens(address(0));
    }

    function test_launchCapMatchesTheSpec() public view {
        assertEq(lens.LAUNCH_CAP(), BaseConstants.DEPOSIT_CAP);
        assertEq(lens.LAUNCH_CAP(), 50_000e6);
    }

    function test_doubleOverAYearIs100Percent() public view {
        (int256 apy, bool ok) = lens.quoteApy(1e6, 2e6, 365 days);
        assertTrue(ok);
        assertEq(apy, int256(1e18));
    }

    function test_halfOverAYearIsMinus50Percent() public view {
        (int256 apy, bool ok) = lens.quoteApy(1e6, 0.5e6, 365 days);
        assertTrue(ok);
        assertEq(apy, int256(-0.5e18));
    }

    function test_totalLossOverAYearIsMinus100Percent() public view {
        (int256 apy, bool ok) = lens.quoteApy(1e6, 0, 365 days);
        assertTrue(ok);
        assertEq(apy, int256(-1e18));
    }

    function test_flatPriceIsARealZero() public view {
        (int256 apy, bool ok) = lens.quoteApy(1e6, 1e6, 12 hours);
        assertTrue(ok);
        assertEq(apy, 0);
    }

    function test_missingInputsAreNotARate() public view {
        (int256 apy, bool ok) = lens.quoteApy(0, 1e6, 12 hours);
        assertFalse(ok);
        assertEq(apy, 0);
        (apy, ok) = lens.quoteApy(1e6, 2e6, 0);
        assertFalse(ok);
        assertEq(apy, 0);
    }

    function test_extremeInputsDoNotRevertOrInvent() public view {
        (int256 apy, bool ok) = lens.quoteApy(type(uint256).max, type(uint256).max, type(uint256).max);
        assertFalse(ok);
        assertEq(apy, 0);
        (apy, ok) = lens.quoteApy(uint256(type(int256).max), 0, 1);
        assertFalse(ok);
        assertEq(apy, 0);
    }

    function test_tenPercentInTwelveHoursMatchesTheClosedForm() public view {
        // 1e6 -> 1.1e6 over 12h. There are 730 such windows in a 365-day year.
        (int256 apy, bool ok) = lens.quoteApy(1e6, 1.1e6, 12 hours);
        assertTrue(ok);
        assertEq(apy, int256(73e18));
    }

    function test_higherEndPriceIsAHigherRate() public view {
        (int256 low, bool okLow) = lens.quoteApy(1e6, 1.1e6, 30 days);
        (int256 high, bool okHigh) = lens.quoteApy(1e6, 1.2e6, 30 days);
        assertTrue(okLow && okHigh);
        assertGt(high, low);
    }

    function testFuzz_signMatchesThePriceChange(uint128 ppsThen, uint128 ppsNow, uint96 elapsed) public view {
        (int256 apy, bool ok) = lens.quoteApy(ppsThen, ppsNow, elapsed);
        if (ppsThen == 0 || elapsed == 0) {
            assertFalse(ok);
            assertEq(apy, 0);
            return;
        }
        if (!ok) {
            assertEq(apy, 0);
            return;
        }
        if (ppsNow == ppsThen) assertEq(apy, 0);
        else if (ppsNow > ppsThen) assertGe(apy, 0);
        else assertLe(apy, 0);
    }

    /// @dev A 100% gain or a total loss, held for at least 12h, annualizes to at most YEAR/elapsed.
    function testFuzz_fullMoveStaysInsideTheYearBound(uint96 ppsThen, uint96 elapsed) public view {
        vm.assume(ppsThen > 0);
        vm.assume(elapsed >= 12 hours);
        (int256 up, bool okUp) = lens.quoteApy(ppsThen, uint256(ppsThen) * 2, elapsed);
        (int256 down, bool okDown) = lens.quoteApy(ppsThen, 0, elapsed);
        assertTrue(okUp);
        assertTrue(okDown);
        uint256 cap = (uint256(365 days) * 1e18) / uint256(elapsed);
        assertEq(up, int256(cap));
        assertEq(down, -int256(cap));
    }
}

contract CheckpointTest is Test {
    PpsCheckpoint internal points;
    VaultLens internal lens;
    SettableVault internal vault;

    function setUp() public {
        vm.warp(30 days);
        points = new PpsCheckpoint();
        lens = new VaultLens(address(points));
        vault = new SettableVault();
    }

    function test_spacingMatchesTheReportInterval() public view {
        assertEq(points.MIN_SPACING(), 12 hours);
        assertEq(points.MIN_SPACING(), BaseConstants.REPORT_INTERVAL);
        assertEq(points.CAPACITY(), 16);
    }

    function test_noHistoryIsNotARate() public view {
        VaultLens.ApyView memory a = lens.apy(address(vault));
        assertFalse(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.method, lens.APY_NONE());
        assertEq(a.points, 0);
    }

    function test_onePointIsNotARate() public {
        assertTrue(points.record(address(vault)));
        VaultLens.ApyView memory a = lens.apy(address(vault));
        assertEq(a.points, 1);
        assertFalse(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.ppsThen, 1e6);
        assertEq(a.ppsNow, 1e6);
    }

    function test_secondWriteInsideTheSpacingIsIgnored() public {
        assertTrue(points.record(address(vault)));
        vm.warp(block.timestamp + 12 hours - 1);
        vault.setPps(2e6);
        assertFalse(points.record(address(vault)));
        assertEq(lens.apy(address(vault)).points, 1);
        vm.warp(block.timestamp + 1);
        assertTrue(points.record(address(vault)));
        VaultLens.ApyView memory a = lens.apy(address(vault));
        assertTrue(a.sufficient);
        assertEq(a.ppsThen, 1e6);
        assertEq(a.ppsNow, 2e6);
        assertEq(a.elapsed, 12 hours);
        assertEq(a.apyWad, int256(730e18));
    }

    function test_flatWindowIsARealZero() public {
        assertTrue(points.record(address(vault)));
        vm.warp(block.timestamp + 12 hours);
        assertTrue(points.record(address(vault)));
        VaultLens.ApyView memory a = lens.apy(address(vault));
        assertTrue(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.method, lens.APY_CHECKPOINT());
        assertEq(a.points, 2);
    }

    function test_totalLossIsNegativeAndNotDropped() public {
        assertTrue(points.record(address(vault)));
        vm.warp(block.timestamp + 12 hours);
        vault.setPps(0);
        assertTrue(points.record(address(vault)));
        VaultLens.ApyView memory a = lens.apy(address(vault));
        assertTrue(a.sufficient);
        assertEq(a.apyWad, -int256(730e18));
        assertEq(a.ppsNow, 0);
    }

    function test_decimalsChangeStartsANewSeries() public {
        assertTrue(points.record(address(vault)));
        vault.setDecimals(18);
        vault.setPps(1e18);
        assertTrue(points.record(address(vault)));
        (uint256 count, uint256 ppsThen, uint256 ppsNow,,, uint8 dec) = points.window(address(vault));
        assertEq(count, 1);
        assertEq(dec, 18);
        assertEq(ppsThen, 1e18);
        assertEq(ppsNow, 1e18);
        assertFalse(lens.apy(address(vault)).sufficient);
    }

    function test_ringKeepsSixteenPoints() public {
        uint256 start = block.timestamp;
        assertTrue(points.record(address(vault)));
        for (uint256 i = 1; i < 17; i++) {
            vm.warp(start + i * 12 hours);
            assertTrue(points.record(address(vault)));
        }
        (uint256 count,, , uint256 started, uint256 ended,) = points.window(address(vault));
        assertEq(count, 16);
        assertEq(started, start + 12 hours);
        assertEq(ended, start + 16 * 12 hours);
    }

    function test_recordRejectsEmptyTargets() public {
        assertFalse(points.record(address(0)));
        assertFalse(points.record(address(1)));
    }

    function test_emptyVaultApyDoesNotRevert() public view {
        VaultLens.ApyView memory a = lens.apy(address(0));
        assertFalse(a.sufficient);
        assertEq(a.apyWad, 0);
    }
}

contract VaultLensUnitTest is Test {
    address internal constant FACTORY = address(uint160(uint256(keccak256("veriyield.testnet.vault.factory"))));

    MockUSDC internal usdc;
    MockAggregator internal feed;
    TestnetSequencerBypass internal bypass;
    TestnetVault internal vault;
    MockLender internal strategy;
    OracleDepositHook internal hook;
    GuardianModule internal gm;
    AllocatorGuard internal guard;
    Reporter internal reporter;
    PpsCheckpoint internal points;
    VaultLens internal lens;
    TestnetMigrator internal migrator;
    TestnetVault internal v2;

    address internal owner;
    address internal guardian;
    address internal allocator;
    address internal alice;

    function setUp() public {
        vm.warp(30 days);
        owner = makeAddr("owner");
        guardian = makeAddr("guardian");
        allocator = makeAddr("allocator");
        alice = makeAddr("alice");
        _deploy();
        points = new PpsCheckpoint();
        lens = new VaultLens(address(points));
    }

    function test_contractsFitTheRuntimeLimit() public view {
        assertLt(address(lens).code.length, 24_576);
        assertLt(address(points).code.length, 24_576);
    }

    function test_snapshotReadsTheWiredVault() public view {
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.vaultOk);
        assertEq(s.asset, address(usdc));
        assertEq(s.totalAssets, 100e6);
        assertEq(s.totalSupply, 100e6);
        assertEq(s.pricePerShare, 1e6);
        assertEq(s.decimals, 6);
        assertEq(s.depositLimit, 1_000_000e6);
        assertTrue(s.depositLimitKnown);
        assertEq(s.depositLimitRemaining, 1_000_000e6 - 100e6);
        assertEq(s.maxDeposit, 1_000_000e6 - 100e6);
        assertEq(s.launchCap, 50_000e6);
        assertEq(s.launchRemaining, 50_000e6 - 100e6);
        assertEq(s.idle, 100e6);
        assertEq(s.deployed, 0);
        assertTrue(s.balancesMatch);
        assertTrue(s.idleFloorKnown);
        assertTrue(s.aboveIdleFloor);
        assertEq(s.guardIdleFloor, 20e6);
        assertEq(s.bindingIdleFloor, 20e6);
        assertEq(s.strategies.length, 1);
        assertTrue(s.strategies[0].ok);
        assertEq(s.strategies[0].strategy, address(strategy));
        assertEq(s.strategies[0].currentDebt, 0);
        assertEq(s.strategies[0].maxDebt, BaseConstants.AAVE_CAP_ABS);
        assertTrue(s.strategiesKnown);
        assertFalse(s.unlockKnown);
        assertEq(s.profitUnlockingRate, 0);
        assertFalse(s.shutdown);
        assertTrue(s.shutdownKnown);
        assertTrue(s.hookOk);
        assertTrue(s.sequencerOk);
        assertEq(s.feed.feed, address(feed));
        assertTrue(s.feed.ok);
        assertEq(s.feed.decimals, 8);
        assertEq(s.feed.answer, int256(1e8));
        assertEq(s.feed.staleLimit, BaseConstants.STALENESS);
        assertEq(s.feed.age, 0);
        assertFalse(s.feed.isStale);
        assertTrue(s.depositAvailable);
        assertEq(s.depositReason, lens.REASON_OK());
        assertTrue(s.guard.ok);
        assertEq(s.guard.guard, address(guard));
        assertEq(s.guard.epochMoveBps, BaseConstants.EPOCH_MOVE_BPS);
        assertEq(s.guard.cooldown, BaseConstants.COOLDOWN);
        assertEq(s.guard.minIdleBps, BaseConstants.MIN_IDLE_BPS);
        assertEq(s.guard.effectiveMoved, 0);
        assertEq(s.guard.cooldownRemaining, 0);
        assertEq(s.guard.epochBudget, 25e6);
        assertTrue(s.guard.limitsKnown);
        assertTrue(s.reporterOk);
        assertEq(s.reporter, address(reporter));
        assertTrue(s.lastReportKnown);
    }

    function test_emptyAndBrokenComponentsDoNotRevert() public {
        VaultLens.Snapshot memory empty = lens.snapshot(address(0));
        assertFalse(empty.vaultOk);
        assertEq(empty.depositReason, lens.REASON_UNAVAILABLE());
        assertFalse(empty.depositAvailable);
        assertFalse(lens.userView(address(0), alice, address(0)).positionOk);

        HogVault hog = new HogVault();
        (bool ok,) = address(lens).staticcall{gas: 2_000_000}(abi.encodeCall(lens.snapshot, (address(hog))));
        assertTrue(ok);
        VaultLens.Snapshot memory hogShot = lens.snapshot(address(hog));
        assertFalse(hogShot.vaultOk);
        assertEq(hogShot.depositReason, lens.REASON_UNAVAILABLE());

        HogStrategyVault hogStrategy = new HogStrategyVault();
        (ok,) = address(lens).staticcall{gas: 2_000_000}(abi.encodeCall(lens.snapshot, (address(hogStrategy))));
        assertTrue(ok);
        VaultLens.Snapshot memory strategyShot = lens.snapshot(address(hogStrategy));
        assertTrue(strategyShot.vaultOk);
        assertEq(strategyShot.totalAssets, 100e6);
        assertEq(strategyShot.strategies.length, 1);
        assertFalse(strategyShot.strategies[0].ok);

        BrokenVault broken = new BrokenVault();
        VaultLens.Snapshot memory brokenShot = lens.snapshot(address(broken));
        assertTrue(brokenShot.vaultOk);
        assertTrue(brokenShot.strategiesKnown);
        assertEq(brokenShot.strategies.length, 1);
        assertEq(brokenShot.strategies[0].strategy, address(0xBEEF));
        assertFalse(brokenShot.strategies[0].ok);
        assertEq(brokenShot.totalAssets, 100e6);
        assertFalse(brokenShot.guard.ok);
    }

    function test_profitUnlockIsReportedAndNotUsedAsApy() public {
        UnlockVault unlock = new UnlockVault();
        VaultLens.Snapshot memory s = lens.snapshot(address(unlock));
        assertTrue(s.unlockKnown);
        assertEq(s.profitUnlockingRate, 123);
        assertEq(s.fullProfitUnlockDate, 456);
        assertEq(s.profitMaxUnlockTime, 5 days);
        assertFalse(lens.apy(address(unlock)).sufficient);

        assertTrue(points.record(address(unlock)));
        vm.warp(block.timestamp + 12 hours);
        assertTrue(points.record(address(unlock)));
        VaultLens.ApyView memory a = lens.apy(address(unlock));
        assertTrue(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.method, lens.APY_CHECKPOINT());
    }

    function test_staleBoundaryThenStale() public {
        uint256 updatedAt = feed.updatedAt();
        vm.warp(updatedAt + BaseConstants.STALENESS);
        VaultLens.Snapshot memory fresh = lens.snapshot(address(vault));
        assertFalse(fresh.feed.isStale);
        assertEq(fresh.feed.age, BaseConstants.STALENESS);
        assertEq(fresh.depositReason, lens.REASON_OK());
        assertGt(fresh.maxDeposit, 0);

        vm.warp(updatedAt + BaseConstants.STALENESS + 1);
        VaultLens.Snapshot memory stale = lens.snapshot(address(vault));
        assertTrue(stale.feed.isStale);
        assertEq(stale.feed.age, BaseConstants.STALENESS + 1);
        assertEq(stale.depositReason, lens.REASON_STALE());
        assertFalse(stale.depositAvailable);
        assertEq(stale.maxDeposit, 0);
        assertGt(stale.totalAssets, 0);
    }

    function test_guardianPauseBlocksDepositsOnly() public {
        vm.prank(guardian);
        gm.pauseDeposits();
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.depositReason, lens.REASON_PAUSED());
        assertFalse(s.depositAvailable);
        assertEq(s.maxDeposit, 0);
        assertGt(s.pausedUntil, block.timestamp);
        assertTrue(s.launchUnpaused);

        VaultLens.UserView memory u = lens.userView(address(vault), alice, address(0));
        assertEq(u.shares, 100e6);
        assertEq(u.maxRedeem, 100e6);
        assertEq(u.maxWithdraw, 100e6);
        assertTrue(u.positionOk);
    }

    function test_capReached() public {
        uint256 assets = vault.totalAssets();
        vm.prank(guardian);
        gm.lowerCap(assets);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.depositLimit, 100e6);
        assertEq(s.depositLimitRemaining, 0);
        assertEq(s.maxDeposit, 0);
        assertEq(s.depositReason, lens.REASON_CAP());
        assertFalse(s.depositAvailable);
        assertGt(s.launchRemaining, 0);
    }

    function test_depegAndIncompleteRound() public {
        feed.setRound(1, 0.5e8, block.timestamp - 1 hours, block.timestamp, 1);
        VaultLens.Snapshot memory depeg = lens.snapshot(address(vault));
        assertTrue(depeg.feed.ok);
        assertEq(depeg.depositReason, lens.REASON_DEPEG());
        assertFalse(depeg.depositAvailable);

        feed.setRound(4, 1e8, block.timestamp - 1 hours, block.timestamp, 3);
        VaultLens.Snapshot memory incomplete = lens.snapshot(address(vault));
        assertEq(incomplete.depositReason, lens.REASON_ORACLE());
        assertFalse(incomplete.depositAvailable);
    }

    function test_sequencerDown() public {
        vm.etch(address(bypass), address(new DownSequencer()).code);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertFalse(s.sequencerOk);
        assertEq(s.depositReason, lens.REASON_SEQUENCER());
        assertFalse(s.depositAvailable);
        assertEq(s.maxDeposit, 0);
    }

    function test_shutdownWinsOverAStaleFeed() public {
        vm.prank(guardian);
        gm.shutdownVault();
        vm.warp(feed.updatedAt() + BaseConstants.STALENESS + 1);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.shutdown);
        assertTrue(s.feed.isStale);
        assertEq(s.depositReason, lens.REASON_SHUTDOWN());
        assertFalse(s.depositAvailable);
        assertEq(s.maxDeposit, 0);
    }

    function test_epochUsageAndCooldown() public {
        vm.prank(allocator);
        guard.setTargetDebt(address(strategy), 10e6, BaseConstants.MAX_LOSS_BPS);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.strategies[0].currentDebt, 10e6);
        assertEq(s.idle, 90e6);
        assertEq(s.deployed, 10e6);
        assertTrue(s.balancesMatch);
        assertTrue(s.aboveIdleFloor);
        assertEq(s.guard.movedThisEpoch, 10e6);
        assertEq(s.guard.effectiveMoved, 10e6);
        assertEq(s.guard.epochBudget, 25e6);
        assertEq(s.guard.epochRemaining, 15e6);
        assertEq(s.guard.cooldownRemaining, 1 hours);
        assertEq(s.strategies[0].cooldownRemaining, 1 hours);

        vm.warp(block.timestamp + 1 hours);
        s = lens.snapshot(address(vault));
        assertEq(s.guard.cooldownRemaining, 0);
        assertEq(s.guard.effectiveMoved, 10e6);
    }

    function test_epochRollIsVisibleBeforeTheNextMove() public {
        vm.prank(allocator);
        guard.setTargetDebt(address(strategy), 10e6, BaseConstants.MAX_LOSS_BPS);
        uint256 storedStart = guard.epochStart();
        vm.warp(storedStart + 1 days);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(guard.movedThisEpoch(), 10e6);
        assertEq(s.guard.movedThisEpoch, 10e6);
        assertEq(s.guard.effectiveMoved, 0);
        assertEq(s.guard.epochStart, storedStart);
        assertEq(s.guard.epochStartEffective, storedStart + 1 days);
        assertEq(s.guard.epochRemaining, 25e6);
        assertFalse(s.feed.isStale);
        assertEq(s.depositReason, lens.REASON_OK());
    }

    function test_profitPushesIdleUnderTheFloor() public {
        strategy.setExtra(1_000e6);
        vm.prank(makeAddr("keeper"));
        reporter.reportStrategy(address(strategy));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.totalAssets, 1_100e6);
        assertEq(s.idle, 100e6);
        assertEq(s.deployed, 1_000e6);
        assertTrue(s.balancesMatch);
        assertEq(s.guardIdleFloor, 220e6);
        assertEq(s.bindingIdleFloor, 220e6);
        assertTrue(s.idleFloorKnown);
        assertFalse(s.aboveIdleFloor);
        // 100 USDC idle plus 1,000 USDC of booked yield. 1,100 / 100 = 11 tokens per share.
        assertEq(s.pricePerShare, 11e6);
    }

    function test_realizedApyFollowsAReport() public {
        assertTrue(points.record(address(vault)));
        assertFalse(lens.apy(address(vault)).sufficient);
        strategy.setExtra(10e6);
        vm.prank(makeAddr("keeper"));
        reporter.reportStrategy(address(strategy));
        assertEq(vault.pricePerShare(), 1.1e6);
        vm.warp(block.timestamp + 12 hours);
        assertTrue(points.record(address(vault)));
        VaultLens.ApyView memory a = lens.apy(address(vault));
        assertTrue(a.sufficient);
        assertEq(a.method, lens.APY_CHECKPOINT());
        assertEq(a.ppsThen, 1e6);
        assertEq(a.ppsNow, 1.1e6);
        assertEq(a.elapsed, 12 hours);
        assertEq(a.apyWad, int256(73e18));
        (int256 quoted, bool ok) = lens.quoteApy(1e6, 1.1e6, 12 hours);
        assertTrue(ok);
        assertEq(a.apyWad, quoted);
    }

    function test_userViewAndMigrationPreview() public {
        VaultLens.UserView memory plain = lens.userView(address(vault), alice);
        VaultLens.UserView memory withZero = lens.userView(address(vault), alice, address(0));
        assertEq(plain.shares, 100e6);
        assertEq(withZero.shares, plain.shares);
        assertEq(plain.assets, 100e6);
        assertEq(plain.maxWithdraw, 100e6);
        assertEq(plain.maxRedeem, 100e6);
        assertTrue(plain.positionOk);
        assertFalse(plain.migrationRequested);
        assertFalse(withZero.migrationRequested);

        VaultLens.UserView memory preview = lens.userView(address(vault), alice, address(migrator));
        (uint256 shares, uint256 assets, uint256 room) = migrator.quote(alice, type(uint256).max);
        assertTrue(preview.migrationMatches);
        assertTrue(preview.migrationPossible);
        assertEq(preview.v2, address(v2));
        assertEq(preview.migrateShares, shares);
        assertEq(preview.migrateAssets, assets);
        assertEq(preview.migrateRoom, room);

        TestnetMigrator other = new TestnetMigrator(address(v2), address(vault));
        VaultLens.UserView memory mismatch = lens.userView(address(vault), alice, address(other));
        assertTrue(mismatch.migrationRequested);
        assertFalse(mismatch.migrationMatches);
        assertFalse(mismatch.migrationPossible);
        assertEq(mismatch.shares, 100e6);
    }

    function test_shortV2RoomStillReturnsThePreview() public {
        v2.shutdown_vault();
        VaultLens.UserView memory preview = lens.userView(address(vault), alice, address(migrator));
        assertTrue(preview.migrationMatches);
        assertFalse(preview.migrationPossible);
        assertEq(preview.migrateShares, 100e6);
        assertEq(preview.migrateAssets, 100e6);
        assertEq(preview.migrateRoom, 0);
        assertEq(preview.maxWithdraw, 100e6);
    }

    function _deploy() internal {
        usdc = new MockUSDC();
        feed = new MockAggregator();
        feed.setRound(1, 1e8, block.timestamp - 2 hours, block.timestamp, 1);
        bypass = new TestnetSequencerBypass();
        address[] memory proposers = new address[](1);
        proposers[0] = owner;
        VeriYieldTimelock tl48 = new VeriYieldTimelock(60, proposers, proposers, address(this), 60);
        VeriYieldTimelock tl72 = new VeriYieldTimelock(60, proposers, proposers, address(this), 60);
        vault = new TestnetVault(address(usdc), address(this), FACTORY);
        gm = new GuardianModule(owner, guardian, address(vault), address(tl48), address(tl72), address(this), true, false);
        hook = new OracleDepositHook(
            address(vault), address(gm), address(tl48), address(feed), address(bypass), 1_000_000e6, true, true
        );
        strategy = new MockLender(address(vault), address(usdc));
        reporter = new Reporter(address(vault));
        guard = new AllocatorGuard(address(vault), address(gm), address(tl72), allocator, address(strategy));
        VeriYieldRoleManager roles = new VeriYieldRoleManager(
            address(tl72), address(tl48), address(this), address(gm), address(guard), address(reporter), address(usdc), FACTORY
        );
        _handOff(roles);
    }

    function _handOff(VeriYieldRoleManager roles) internal {
        usdc.mint(alice, 100e6);
        vm.startPrank(alice);
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6, alice);
        vm.stopPrank();

        vault.set_deposit_hook(address(hook), false);
        gm.setHook(address(hook));
        gm.close();
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), BaseConstants.AAVE_CAP_ABS);

        roles.commitVault(address(vault));
        vault.transfer_role_manager(address(roles));
        roles.acceptVaultRoleManager();
        roles.grantLaunchRoles(roles.TIMELOCK_48());
        roles.close();

        v2 = new TestnetVault(address(usdc), address(this), FACTORY);
        migrator = new TestnetMigrator(address(vault), address(v2));
    }
}

contract DeployVaultLensScriptTest is Test {
    function test_simulateDoesNotReadAKeyOrChangeTheManifest() public {
        vm.chainId(31337);
        vm.setEnv("PRIVATE_KEY", "0x2");
        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0");
        // Env set by another test in this contract is visible here.
        vm.setEnv("VERIYIELD_DEPLOY_LENS", "false");
        DeployVaultLens script = new DeployVaultLens();
        assertFalse(script.broadcastAllowed());
        bytes32 before = keccak256(bytes(vm.readFile("./deployments/base-sepolia.json")));
        (address checkpoint, address lens) = script.simulate();
        assertGt(checkpoint.code.length, 0);
        assertGt(lens.code.length, 0);
        assertEq(address(VaultLens(lens).checkpoints()), checkpoint);
        assertEq(keccak256(bytes(vm.readFile("./deployments/base-sepolia.json"))), before);
    }

    function test_broadcastKeyIgnoresAGenericPrivateKey() public {
        vm.setEnv("PRIVATE_KEY", "0x2");
        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0");
        DeployVaultLens script = new DeployVaultLens();
        vm.expectRevert(DeployVaultLens.TestnetKeyRequired.selector);
        script.requireBroadcastKey();
        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0x1");
        script.requireBroadcastKey();
        vm.setEnv("VERIYIELD_DEPLOY_LENS", "true");
        assertTrue(script.broadcastAllowed());
        vm.setEnv("VERIYIELD_DEPLOY_LENS", "false");
    }

    function test_runRefusesMainnetAndOtherChains() public {
        DeployVaultLens script = new DeployVaultLens();
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(DeployVaultLens.MainnetBlocked.selector);
        script.run();
        vm.expectRevert(DeployVaultLens.MainnetBlocked.selector);
        script.simulate();

        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(DeployVaultLens.WrongChain.selector, uint256(1)));
        script.run();
        vm.expectRevert(abi.encodeWithSelector(DeployVaultLens.WrongChain.selector, uint256(1)));
        script.simulate();
        vm.chainId(31337);
    }
}
