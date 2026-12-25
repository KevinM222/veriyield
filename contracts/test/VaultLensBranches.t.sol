// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {PpsCheckpoint} from "../src/lens/PpsCheckpoint.sol";
import {VaultLens} from "../src/lens/VaultLens.sol";

contract RolePin {
    address public vault;
    address public ALLOCATOR_GUARD;
    address public REPORTER;

    constructor(address vault_, address guard_, address reporter_) {
        vault = vault_;
        ALLOCATOR_GUARD = guard_;
        REPORTER = reporter_;
    }
}

contract GuardPin {
    address public VAULT;
    uint256 public epochStart;
    uint256 public movedThisEpoch;
    uint256 public epochMoveBps;
    uint256 public cooldown;
    uint256 public minIdleBps;
    mapping(address => uint256) public lastMove;

    constructor(address vault_) {
        VAULT = vault_;
        epochStart = block.timestamp;
        epochMoveBps = 2_500;
        cooldown = 1 hours;
        minIdleBps = 2_000;
    }

    function setMoved(uint256 next) external {
        movedThisEpoch = next;
    }

    function setBps(uint256 next) external {
        epochMoveBps = next;
    }

    function setIdleBps(uint256 next) external {
        minIdleBps = next;
    }

    function setEpochStart(uint256 next) external {
        epochStart = next;
    }

    function setLast(address strategy, uint256 ts) external {
        lastMove[strategy] = ts;
    }

    function setCooldown(uint256 next) external {
        cooldown = next;
    }
}

contract ReporterPin {
    address public VAULT;
    uint256 public lastVaultReport;
    mapping(address => uint256) public lastReport;

    constructor(address vault_) {
        VAULT = vault_;
    }

    function setStrategyReport(address strategy, uint256 ts) external {
        lastReport[strategy] = ts;
    }

    function setVaultReport(uint256 ts) external {
        lastVaultReport = ts;
    }
}

contract LimitVault {
    address public asset = address(0xA11);
    uint256 public totalAssets = 100e6;
    uint256 public totalSupply = 100e6;
    uint256 public idle = 100e6;
    uint256 public debt = 0;
    uint256 public pps = 1e6;
    uint8 public dec = 6;
    uint256 public limit = 1_000e6;
    uint256 public minIdle = 5e6;
    bool public shutdown;
    address public hook;
    address public roleManager;
    address public strat = address(0x51);
    bool public useQueue;
    address[] internal queue;
    mapping(address => uint256) public shares;

    function setTotals(uint256 assets, uint256 supply) external {
        totalAssets = assets;
        totalSupply = supply;
    }

    function setIdleDebt(uint256 idle_, uint256 debt_) external {
        idle = idle_;
        debt = debt_;
    }

    function setLimit(uint256 next) external {
        limit = next;
    }

    function setHook(address next) external {
        hook = next;
    }

    function setRoleManager(address next) external {
        roleManager = next;
    }

    function setShutdown(bool next) external {
        shutdown = next;
    }

    function setMinIdle(uint256 next) external {
        minIdle = next;
    }

    function setPps(uint256 next) external {
        pps = next;
    }

    function setQueue(address[] calldata next) external {
        useQueue = true;
        queue = next;
    }

    function setStrategy(address next) external {
        strat = next;
    }

    function setShares(address who, uint256 amount) external {
        shares[who] = amount;
    }

    function pricePerShare() external view returns (uint256) {
        return pps;
    }

    function decimals() external view returns (uint8) {
        return dec;
    }

    function totalIdle() external view returns (uint256) {
        return idle;
    }

    function totalDebt() external view returns (uint256) {
        return debt;
    }

    function minimum_total_idle() external view returns (uint256) {
        return minIdle;
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    function maxDeposit(address) external view returns (uint256) {
        return shutdown ? 0 : limit;
    }

    function deposit_hook() external view returns (address) {
        return hook;
    }

    function deposit_limit() external view returns (uint256) {
        return limit;
    }

    function role_manager() external view returns (address) {
        return roleManager;
    }

    function strategy() external view returns (address) {
        return strat;
    }

    function get_default_queue() external view returns (address[] memory) {
        if (!useQueue) revert("no queue");
        return queue;
    }

    function strategies(address) external view returns (uint256, uint256, uint256, uint256) {
        return (1, 2, debt, 50e6);
    }

    function balanceOf(address who) external view returns (uint256) {
        return shares[who];
    }

    function convertToAssets(uint256 amount) external view returns (uint256) {
        if (totalSupply == 0) return amount;
        return amount * totalAssets / totalSupply;
    }

    function convertToShares(uint256 amount) external view returns (uint256) {
        if (totalSupply == 0 || totalAssets == 0) return amount;
        return amount * totalSupply / totalAssets;
    }

    function maxWithdraw(address who) external view returns (uint256) {
        return this.convertToAssets(shares[who]);
    }

    function maxRedeem(address who) external view returns (uint256) {
        return shares[who];
    }
}

contract BoundHook {
    address public VAULT;
    address public priceFeed;
    address public sequencerFeed;
    uint256 internal cap_;
    bool internal launchUnpaused_;
    uint256 internal pausedUntil_;
    bool public exposeCap = true;
    bool public exposePause = true;

    constructor(address vault_) {
        VAULT = vault_;
        cap_ = 1_000e6;
        launchUnpaused_ = true;
    }

    function setVault(address next) external {
        VAULT = next;
    }

    function setFeeds(address price, address seq) external {
        priceFeed = price;
        sequencerFeed = seq;
    }

    function setCap(uint256 next) external {
        cap_ = next;
    }

    function setLaunch(bool next) external {
        launchUnpaused_ = next;
    }

    function setPausedUntil(uint256 next) external {
        pausedUntil_ = next;
    }

    function hideCap() external {
        exposeCap = false;
    }

    function hidePause() external {
        exposePause = false;
    }

    function cap() external view returns (uint256) {
        require(exposeCap, "cap");
        return cap_;
    }

    function launchUnpaused() external view returns (bool) {
        require(exposePause, "pause");
        return launchUnpaused_;
    }

    function pausedUntil() external view returns (uint256) {
        require(exposePause, "pause");
        return pausedUntil_;
    }
}

contract BareFeed {
    uint8 internal decimals_ = 8;
    uint80 public roundId = 1;
    int256 public answer = 1e8;
    uint256 public startedAt;
    uint256 public updatedAt;
    uint80 public answeredInRound = 1;
    bool public decimalsOk = true;
    bool public roundOk = true;

    constructor() {
        startedAt = block.timestamp - 2 hours;
        updatedAt = block.timestamp;
    }

    function setDecimalsOk(bool next) external {
        decimalsOk = next;
    }

    function setRoundOk(bool next) external {
        roundOk = next;
    }

    function setAnswer(int256 next) external {
        answer = next;
    }

    function setUpdatedAt(uint256 next) external {
        updatedAt = next;
    }

    function setStartedAt(uint256 next) external {
        startedAt = next;
    }

    function setDecimals(uint8 next) external {
        decimals_ = next;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(roundOk, "round");
        return (roundId, answer, startedAt, updatedAt, answeredInRound);
    }

    function decimals() external view returns (uint8) {
        require(decimalsOk, "decimals");
        return decimals_;
    }
}

contract FutureCheckpoint {
    function window(address) external view returns (uint256, uint256, uint256, uint256, uint256, uint8) {
        return (2, 1e6, 1e6, block.timestamp + 10, block.timestamp, 6);
    }
}

contract ShortWindowCheckpoint {
    function window(address) external view returns (uint256, uint256, uint256, uint256, uint256, uint8) {
        return (2, 1e6, 1.1e6, block.timestamp, block.timestamp + 1 hours, 6);
    }
}

contract WidePpsCheckpoint {
    function window(address) external view returns (uint256, uint256, uint256, uint256, uint256, uint8) {
        return (2, 1, type(uint256).max, block.timestamp, block.timestamp + 12 hours, 6);
    }
}

contract MigratorPin {
    address public v1;
    address public v2;

    constructor(address v1_, address v2_) {
        v1 = v1_;
        v2 = v2_;
    }
}

contract NoShareVault {
    function maxWithdraw(address) external pure returns (uint256) {
        return 1;
    }

    function maxRedeem(address) external pure returns (uint256) {
        return 1;
    }
}

/// @notice Snapshot, APY, and user-view branches that the wired vault does not hit.
contract VaultLensBranchesTest is Test {
    VaultLens internal lens;
    LimitVault internal vault;
    address internal alice;

    function setUp() public {
        vm.warp(30 days);
        lens = new VaultLens(address(0));
        vault = new LimitVault();
        alice = makeAddr("alice");
        vault.setShares(alice, 40e6);
    }

    function test_vaultDepositLimitIsUsedWhenNoHookIsBound() public view {
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.vaultOk);
        assertEq(s.depositLimit, 1_000e6);
        assertTrue(s.depositLimitKnown);
        assertEq(s.depositLimitRemaining, 900e6);
        assertEq(s.maxDeposit, 1_000e6);
        assertTrue(s.depositAvailable);
        assertEq(s.depositReason, lens.REASON_OK());
        assertFalse(s.hookOk);
        assertEq(s.strategies.length, 1);
        assertEq(s.strategies[0].strategy, address(0x51));
        assertTrue(s.strategiesKnown);
        assertTrue(s.idleFloorKnown);
        assertEq(s.bindingIdleFloor, 5e6);
        assertTrue(s.aboveIdleFloor);
    }

    function test_zeroVaultDepositLimitIsACap() public {
        vault.setLimit(0);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.maxDeposit, 0);
        assertEq(s.depositReason, lens.REASON_CAP());
        assertFalse(s.depositAvailable);
        assertEq(s.totalAssets, 100e6);
    }

    function test_hookBoundToAnotherVaultFallsBackToTheVaultLimit() public {
        BoundHook hook = new BoundHook(address(0xBEEF));
        vault.setHook(address(hook));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.hook, address(0));
        assertFalse(s.hookOk);
        assertEq(s.depositLimit, 1_000e6);
        assertEq(s.depositReason, lens.REASON_OK());
        assertTrue(s.depositAvailable);
    }

    function test_hookCapFailureFallsBackToTheVaultLimit() public {
        BoundHook hook = new BoundHook(address(vault));
        hook.hideCap();
        vault.setHook(address(hook));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.hook, address(hook));
        assertEq(s.depositLimit, 1_000e6);
        assertTrue(s.depositLimitKnown);
        assertTrue(s.hookOk);
        assertEq(s.depositReason, lens.REASON_SEQUENCER());
        assertFalse(s.depositAvailable);
    }

    function test_launchPauseAndExpiredGuardianPause() public {
        BoundHook hook = new BoundHook(address(vault));
        vault.setHook(address(hook));
        hook.setLaunch(false);
        VaultLens.Snapshot memory launch = lens.snapshot(address(vault));
        assertTrue(launch.hookOk);
        assertFalse(launch.launchUnpaused);
        assertEq(launch.depositReason, lens.REASON_PAUSED());
        assertFalse(launch.depositAvailable);

        hook.setLaunch(true);
        hook.setPausedUntil(block.timestamp - 1);
        VaultLens.Snapshot memory expired = lens.snapshot(address(vault));
        assertEq(expired.pausedUntil, block.timestamp - 1);
        assertTrue(expired.launchUnpaused);
        // Feeds are unset, so the next failure is the sequencer, not the pause.
        assertEq(expired.depositReason, lens.REASON_SEQUENCER());
        assertFalse(expired.depositAvailable);
    }

    function test_missingHookPauseFieldsLeaveTheHookUnread() public {
        BoundHook hook = new BoundHook(address(vault));
        hook.hidePause();
        vault.setHook(address(hook));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertEq(s.hook, address(hook));
        assertFalse(s.hookOk);
        assertEq(s.depositReason, lens.REASON_OK());
        assertTrue(s.depositAvailable);
        assertEq(s.maxDeposit, 1_000e6);
    }

    function _openHook() internal returns (BoundHook hook, BareFeed price, BareFeed seq) {
        hook = new BoundHook(address(vault));
        price = new BareFeed();
        seq = new BareFeed();
        seq.setAnswer(0);
        hook.setFeeds(address(price), address(seq));
        vault.setHook(address(hook));
    }

    function test_boundHookReadsAHealthyFeedAndSequencer() public {
        (, BareFeed price,) = _openHook();
        VaultLens.Snapshot memory open = lens.snapshot(address(vault));
        assertTrue(open.hookOk);
        assertTrue(open.sequencerOk);
        assertTrue(open.feed.ok);
        assertEq(open.feed.feed, address(price));
        assertEq(open.depositReason, lens.REASON_OK());
        assertEq(open.feed.decimals, 8);
        assertTrue(open.depositAvailable);
    }

    function test_feedOracleAndDepegBranches() public {
        (, BareFeed price,) = _openHook();
        price.setAnswer(0);
        VaultLens.Snapshot memory zero = lens.snapshot(address(vault));
        assertEq(zero.depositReason, lens.REASON_ORACLE());
        assertFalse(zero.depositAvailable);
        assertEq(zero.feed.answer, 0);

        price.setAnswer(1e8);
        price.setUpdatedAt(0);
        VaultLens.Snapshot memory unset = lens.snapshot(address(vault));
        assertFalse(unset.feed.ok);
        assertEq(unset.feed.updatedAt, 0);
        assertEq(unset.depositReason, lens.REASON_ORACLE());

        price.setUpdatedAt(block.timestamp + 10);
        VaultLens.Snapshot memory future = lens.snapshot(address(vault));
        assertFalse(future.feed.ok);
        assertEq(future.feed.updatedAt, block.timestamp + 10);
        assertEq(future.depositReason, lens.REASON_ORACLE());

        price.setUpdatedAt(block.timestamp);
        price.setAnswer(103_000_000);
        VaultLens.Snapshot memory rich = lens.snapshot(address(vault));
        assertEq(rich.depositReason, lens.REASON_DEPEG());
        assertTrue(rich.feed.ok);
        assertEq(rich.feed.answer, 103_000_000);

        price.setAnswer(1e8);
        price.setDecimalsOk(false);
        VaultLens.Snapshot memory noDec = lens.snapshot(address(vault));
        assertEq(noDec.feed.feed, address(price));
        assertEq(noDec.feed.decimals, 0);
        assertTrue(noDec.feed.ok);
        assertEq(noDec.depositReason, lens.REASON_OK());

        price.setDecimalsOk(true);
        price.setRoundOk(false);
        VaultLens.Snapshot memory noRound = lens.snapshot(address(vault));
        assertFalse(noRound.feed.ok);
        assertEq(noRound.depositReason, lens.REASON_ORACLE());
        assertFalse(noRound.depositAvailable);
    }

    function test_missingFeedAndSequencerBranches() public {
        (BoundHook hook, BareFeed price, BareFeed seq) = _openHook();
        hook.setFeeds(address(0), address(seq));
        VaultLens.Snapshot memory noFeed = lens.snapshot(address(vault));
        assertEq(noFeed.feed.feed, address(0));
        assertEq(noFeed.depositReason, lens.REASON_ORACLE());
        assertTrue(noFeed.hookOk);

        hook.setFeeds(address(price), address(0));
        VaultLens.Snapshot memory noSeq = lens.snapshot(address(vault));
        assertFalse(noSeq.sequencerOk);
        assertEq(noSeq.depositReason, lens.REASON_SEQUENCER());
        assertEq(noSeq.feed.feed, address(price));
    }

    function test_sequencerRoundAndGraceBranches() public {
        (, , BareFeed seq) = _openHook();
        seq.setRoundOk(false);
        VaultLens.Snapshot memory seqRound = lens.snapshot(address(vault));
        assertFalse(seqRound.sequencerOk);
        assertEq(seqRound.depositReason, lens.REASON_SEQUENCER());

        seq.setRoundOk(true);
        seq.setAnswer(1);
        VaultLens.Snapshot memory seqDown = lens.snapshot(address(vault));
        assertFalse(seqDown.sequencerOk);
        assertEq(seqDown.depositReason, lens.REASON_SEQUENCER());

        seq.setAnswer(0);
        seq.setStartedAt(0);
        VaultLens.Snapshot memory seqStart = lens.snapshot(address(vault));
        assertFalse(seqStart.sequencerOk);
        assertEq(seqStart.depositReason, lens.REASON_SEQUENCER());

        seq.setStartedAt(block.timestamp - 2 hours);
        seq.setUpdatedAt(0);
        VaultLens.Snapshot memory seqUpdated = lens.snapshot(address(vault));
        assertFalse(seqUpdated.sequencerOk);

        seq.setUpdatedAt(block.timestamp + 5);
        VaultLens.Snapshot memory seqFuture = lens.snapshot(address(vault));
        assertFalse(seqFuture.sequencerOk);

        seq.setUpdatedAt(block.timestamp);
        seq.setStartedAt(block.timestamp + 5);
        VaultLens.Snapshot memory seqAhead = lens.snapshot(address(vault));
        assertFalse(seqAhead.sequencerOk);

        seq.setStartedAt(block.timestamp - 10 minutes);
        VaultLens.Snapshot memory grace = lens.snapshot(address(vault));
        assertFalse(grace.sequencerOk);
        assertEq(grace.depositReason, lens.REASON_SEQUENCER());
        assertFalse(grace.depositAvailable);

        seq.setStartedAt(block.timestamp - 2 hours);
        VaultLens.Snapshot memory recovered = lens.snapshot(address(vault));
        assertTrue(recovered.sequencerOk);
        assertEq(recovered.depositReason, lens.REASON_OK());
        assertTrue(recovered.depositAvailable);
        assertEq(recovered.maxDeposit, 1_000e6);
    }

    function test_roleManagerGuardAndReporterMustPinThisVault() public {
        GuardPin guard = new GuardPin(address(vault));
        ReporterPin reporter = new ReporterPin(address(vault));
        RolePin roles = new RolePin(address(vault), address(guard), address(reporter));
        vault.setRoleManager(address(roles));
        reporter.setStrategyReport(address(0x51), 11);
        reporter.setVaultReport(22);

        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.guard.ok);
        assertEq(s.guard.guard, address(guard));
        assertTrue(s.reporterOk);
        assertEq(s.reporter, address(reporter));
        assertEq(s.lastReport, 22);
        assertTrue(s.lastReportKnown);
        assertEq(s.guard.epochBudget, 25e6);
        assertEq(s.guard.epochRemaining, 25e6);

        RolePin otherRoles = new RolePin(address(0xBEEF), address(guard), address(reporter));
        vault.setRoleManager(address(otherRoles));
        VaultLens.Snapshot memory mismatched = lens.snapshot(address(vault));
        assertFalse(mismatched.guard.ok);
        assertFalse(mismatched.reporterOk);
        assertEq(mismatched.totalAssets, 100e6);

        GuardPin foreignGuard = new GuardPin(address(0xBEEF));
        RolePin guardRoles = new RolePin(address(vault), address(foreignGuard), address(reporter));
        vault.setRoleManager(address(guardRoles));
        VaultLens.Snapshot memory foreign = lens.snapshot(address(vault));
        assertFalse(foreign.guard.ok);
        assertTrue(foreign.reporterOk);

        ReporterPin foreignReporter = new ReporterPin(address(0xBEEF));
        RolePin reporterRoles = new RolePin(address(vault), address(guard), address(foreignReporter));
        vault.setRoleManager(address(reporterRoles));
        VaultLens.Snapshot memory noReporter = lens.snapshot(address(vault));
        assertTrue(noReporter.guard.ok);
        assertFalse(noReporter.reporterOk);
        assertEq(noReporter.guard.guard, address(guard));
    }

    function test_guardBudgetIdleFloorAndCooldownEdges() public {
        GuardPin guard = new GuardPin(address(vault));
        ReporterPin reporter = new ReporterPin(address(vault));
        vault.setRoleManager(address(new RolePin(address(vault), address(guard), address(reporter))));
        guard.setLast(address(0x51), block.timestamp);
        VaultLens.Snapshot memory cooling = lens.snapshot(address(vault));
        assertEq(cooling.strategies[0].lastMove, block.timestamp);
        assertEq(cooling.strategies[0].cooldownRemaining, 1 hours);
        assertEq(cooling.guard.cooldownRemaining, 1 hours);
        assertEq(cooling.guardIdleFloor, 20e6);
        assertEq(cooling.bindingIdleFloor, 20e6);

        vault.setIdleDebt(10e6, 90e6);
        VaultLens.Snapshot memory under = lens.snapshot(address(vault));
        assertEq(under.idle, 10e6);
        assertEq(under.deployed, 90e6);
        assertTrue(under.balancesMatch);
        assertFalse(under.aboveIdleFloor);

        guard.setBps(10_001);
        VaultLens.Snapshot memory badBps = lens.snapshot(address(vault));
        assertTrue(badBps.guard.ok);
        assertFalse(badBps.guard.limitsKnown);
        assertEq(badBps.guard.epochBudget, 0);

        guard.setBps(2_500);
        vault.setTotals(type(uint256).max, 100e6);
        VaultLens.Snapshot memory overflow = lens.snapshot(address(vault));
        assertTrue(overflow.vaultOk);
        assertFalse(overflow.guard.limitsKnown);
        assertEq(overflow.launchRemaining, 0);

        vault.setTotals(100e6, 100e6);
        vault.setIdleDebt(type(uint256).max, 1);
        VaultLens.Snapshot memory sumOverflow = lens.snapshot(address(vault));
        assertTrue(sumOverflow.balancesKnown);
        assertFalse(sumOverflow.balancesMatch);

        vault.setIdleDebt(40e6, 50e6);
        VaultLens.Snapshot memory mismatch = lens.snapshot(address(vault));
        assertTrue(mismatch.balancesKnown);
        assertFalse(mismatch.balancesMatch);
        assertEq(mismatch.idle, 40e6);
        assertEq(mismatch.deployed, 50e6);
        assertEq(mismatch.totalAssets, 100e6);

        guard.setIdleBps(10_001);
        vault.setIdleDebt(100e6, 0);
        VaultLens.Snapshot memory badIdle = lens.snapshot(address(vault));
        assertFalse(badIdle.idleFloorKnown);
        assertEq(badIdle.guardIdleFloor, 0);

        guard.setIdleBps(2_000);
        guard.setEpochStart(type(uint256).max - 10);
        VaultLens.Snapshot memory late = lens.snapshot(address(vault));
        assertEq(late.guard.epochStart, type(uint256).max - 10);
        assertEq(late.guard.effectiveMoved, 0);
        assertEq(late.guard.epochStartEffective, type(uint256).max - 10);

        guard.setLast(address(0x51), type(uint256).max - 10);
        guard.setCooldown(100);
        VaultLens.Snapshot memory wrap = lens.snapshot(address(vault));
        assertEq(wrap.strategies[0].lastMove, type(uint256).max - 10);
        assertEq(wrap.strategies[0].cooldownRemaining, 0);
    }

    function test_queueReplacesTheSingleStrategyAndEmptyQueueStaysKnown() public {
        address[] memory two = new address[](2);
        two[0] = address(0x51);
        two[1] = address(0x52);
        vault.setQueue(two);
        VaultLens.Snapshot memory queued = lens.snapshot(address(vault));
        assertTrue(queued.strategiesKnown);
        assertEq(queued.strategies.length, 2);
        assertEq(queued.strategies[1].strategy, address(0x52));
        assertTrue(queued.strategies[1].ok);
        assertEq(queued.strategies[1].maxDebt, 50e6);

        address[] memory none = new address[](0);
        vault.setQueue(none);
        VaultLens.Snapshot memory empty = lens.snapshot(address(vault));
        assertTrue(empty.strategiesKnown);
        assertEq(empty.strategies.length, 1);
        assertEq(empty.strategies[0].strategy, address(0x51));
    }

    function test_assetsAtTheLaunchCapLeaveNoLaunchRoom() public {
        vault.setTotals(BaseConstants.DEPOSIT_CAP, BaseConstants.DEPOSIT_CAP);
        vault.setIdleDebt(BaseConstants.DEPOSIT_CAP, 0);
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.vaultOk);
        assertEq(s.totalAssets, 50_000e6);
        assertEq(s.launchRemaining, 0);
        assertEq(s.launchCap, 50_000e6);
    }

    function test_shutdownUnknownWhenTheFlagCannotBeRead() public {
        VaultLens.Snapshot memory s = lens.snapshot(address(new NoShareVault()));
        assertFalse(s.vaultOk);
        assertFalse(s.shutdownKnown);
        assertEq(s.depositReason, lens.REASON_UNAVAILABLE());
        assertFalse(s.depositAvailable);
    }

    function test_userViewAndMigrationFailureBranches() public {
        VaultLens.UserView memory missing = lens.userView(address(new NoShareVault()), alice);
        assertFalse(missing.sharesKnown);
        assertFalse(missing.positionOk);
        assertEq(missing.maxWithdraw, 1);
        assertEq(missing.maxRedeem, 1);

        LimitVault v2 = new LimitVault();
        v2.setShares(alice, 0);
        MigratorPin migrator = new MigratorPin(address(vault), address(v2));
        VaultLens.UserView memory preview = lens.userView(address(vault), alice, address(migrator));
        assertTrue(preview.migrationMatches);
        assertEq(preview.migrateShares, 40e6);
        assertEq(preview.migrateAssets, 40e6);
        assertEq(preview.migrateRoom, 1_000e6);
        assertTrue(preview.migrationPossible);

        vault.setShares(alice, 0);
        VaultLens.UserView memory empty = lens.userView(address(vault), alice, address(migrator));
        assertEq(empty.shares, 0);
        assertEq(empty.assets, 0);
        assertFalse(empty.migrationPossible);
        assertTrue(empty.migrationMatches);

        vault.setShares(alice, 40e6);
        AssetVault foreign = new AssetVault(address(0xB0B));
        MigratorPin crossed = new MigratorPin(address(vault), address(foreign));
        VaultLens.UserView memory crossedPreview = lens.userView(address(vault), alice, address(crossed));
        assertTrue(crossedPreview.migrationMatches);
        assertFalse(crossedPreview.migrationPossible);
        assertEq(crossedPreview.migrateAssets, 40e6);
        assertEq(crossedPreview.v2, address(foreign));

        MigratorPin unread = new MigratorPin(address(vault), address(new NoShareVault()));
        VaultLens.UserView memory unreadPreview = lens.userView(address(vault), alice, address(unread));
        assertTrue(unreadPreview.migrationMatches);
        assertFalse(unreadPreview.migrationPossible);
        assertEq(unreadPreview.migrateRoom, 0);
    }

    function test_apyRejectsABackwardsOrShortOrOverflowingWindow() public {
        VaultLens futureLens = new VaultLens(address(new FutureCheckpoint()));
        VaultLens.ApyView memory future = futureLens.apy(address(vault));
        assertEq(future.points, 2);
        assertEq(future.ppsThen, 1e6);
        assertFalse(future.sufficient);
        assertEq(future.apyWad, 0);
        assertEq(future.method, futureLens.APY_NONE());

        VaultLens shortLens = new VaultLens(address(new ShortWindowCheckpoint()));
        VaultLens.ApyView memory short = shortLens.apy(address(vault));
        assertEq(short.points, 2);
        assertEq(short.elapsed, 1 hours);
        assertFalse(short.sufficient);
        assertEq(short.ppsNow, 1.1e6);

        VaultLens wideLens = new VaultLens(address(new WidePpsCheckpoint()));
        VaultLens.ApyView memory wide = wideLens.apy(address(vault));
        assertEq(wide.points, 2);
        assertEq(wide.elapsed, 12 hours);
        assertFalse(wide.sufficient);
        assertEq(wide.apyWad, 0);

        VaultLens brokenLens = new VaultLens(address(new NoShareVault()));
        VaultLens.ApyView memory broken = brokenLens.apy(address(vault));
        assertFalse(broken.sufficient);
        assertEq(broken.points, 0);
        assertEq(broken.method, brokenLens.APY_NONE());
    }

    function test_missingGuardFieldsLeaveTheGuardUnread() public {
        vault.setRoleManager(address(new RolePin(address(vault), address(new LimitVault()), address(0))));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertFalse(s.guard.ok);
        assertEq(s.guard.epochBudget, 0);
        assertTrue(s.vaultOk);
        assertEq(s.totalAssets, 100e6);
    }

    function test_apyZeroVaultIsNotARateEvenWithACheckpoint() public {
        PpsCheckpoint points = new PpsCheckpoint();
        VaultLens withPoints = new VaultLens(address(points));
        VaultLens.ApyView memory a = withPoints.apy(address(0));
        assertFalse(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.points, 0);
        assertEq(a.method, withPoints.APY_NONE());
    }

    function test_emptyQueueAndZeroStrategyStayKnown() public {
        vault.setQueue(new address[](0));
        vault.setStrategy(address(0));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.strategiesKnown);
        assertEq(s.strategies.length, 0);
        assertEq(s.totalAssets, 100e6);
        assertTrue(s.vaultOk);
    }

    function test_partialGuardReporterAndCooldownReads() public {
        PartialGuard guard = new PartialGuard(address(vault));
        PartialReporter reporter = new PartialReporter(address(vault));
        vault.setRoleManager(address(new RolePin(address(vault), address(guard), address(reporter))));
        VaultLens.Snapshot memory partials = lens.snapshot(address(vault));
        assertFalse(partials.guard.ok);
        assertTrue(partials.reporterOk);
        assertEq(partials.reporter, address(reporter));
        assertEq(partials.lastReport, 2);
        assertTrue(partials.lastReportKnown);
        assertEq(partials.strategies[0].lastMove, 0);
        assertEq(partials.strategies[0].cooldownRemaining, 0);

        GuardPin fullGuard = new GuardPin(address(vault));
        vault.setRoleManager(address(new RolePin(address(vault), address(fullGuard), address(reporter))));
        vault.setQueue(new address[](0));
        vault.setStrategy(address(0));
        VaultLens.Snapshot memory noStrat = lens.snapshot(address(vault));
        assertTrue(noStrat.guard.ok);
        assertEq(noStrat.strategies.length, 0);
        assertEq(noStrat.guard.primaryLastMove, 0);
        assertEq(noStrat.guard.cooldownRemaining, 0);
        assertEq(noStrat.guard.epochBudget, 25e6);
    }

    function test_guardWithoutVaultTotalsLeavesLimitsUnknown() public {
        GuardPin guard = new GuardPin(address(0xBEEF));
        BareTotalsVault bare = new BareTotalsVault(address(guard));
        guard = new GuardPin(address(bare));
        bare.setGuard(address(guard));
        VaultLens.Snapshot memory s = lens.snapshot(address(bare));
        assertFalse(s.vaultOk);
        assertTrue(s.guard.ok);
        assertFalse(s.guard.limitsKnown);
        assertEq(s.guard.epochBudget, 0);
        assertEq(s.guard.guard, address(guard));
        assertFalse(s.balancesKnown);
        assertFalse(s.idleFloorKnown);
    }

    function test_apyZeroVaultWithACheckpointReturnsNoRate() public {
        PpsCheckpoint points = new PpsCheckpoint();
        VaultLens withPoints = new VaultLens(address(points));
        assertEq(address(withPoints.checkpoints()), address(points));
        VaultLens.ApyView memory a = withPoints.apy(address(0));
        assertFalse(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.points, 0);
        assertEq(a.method, withPoints.APY_NONE());
        assertEq(a.elapsed, 0);
    }

    function test_failedLastMoveLeavesCooldownAtZero() public {
        GuardWithoutLastMove guard = new GuardWithoutLastMove(address(vault));
        vault.setRoleManager(address(new RolePin(address(vault), address(guard), address(0))));
        VaultLens.Snapshot memory s = lens.snapshot(address(vault));
        assertTrue(s.guard.ok);
        assertEq(s.guard.guard, address(guard));
        assertEq(s.strategies.length, 1);
        assertEq(s.strategies[0].strategy, address(0x51));
        assertEq(s.strategies[0].lastMove, 0);
        assertEq(s.strategies[0].cooldownRemaining, 0);
        assertEq(s.guard.cooldownRemaining, 0);
        assertEq(s.guard.epochBudget, 25e6);
        assertEq(s.totalAssets, 100e6);
    }

    function test_missingVaultMinimumSkipsTheIdleFloor() public {
        VaultWithoutMinimum bare = new VaultWithoutMinimum();
        VaultLens.Snapshot memory s = lens.snapshot(address(bare));
        assertTrue(s.vaultOk);
        assertTrue(s.balancesKnown);
        assertEq(s.idle, 80e6);
        assertEq(s.deployed, 20e6);
        assertTrue(s.balancesMatch);
        assertFalse(s.vaultMinimumKnown);
        assertFalse(s.idleFloorKnown);
        assertEq(s.bindingIdleFloor, 0);
        assertFalse(s.aboveIdleFloor);
        assertEq(s.totalAssets, 100e6);
    }

    function test_missingMaxDepositIsUnavailable() public {
        NoMaxVault noMax = new NoMaxVault();
        VaultLens.Snapshot memory noHook = lens.snapshot(address(noMax));
        assertTrue(noHook.vaultOk);
        assertFalse(noHook.maxDepositKnown);
        assertFalse(noHook.hookOk);
        assertEq(noHook.depositReason, lens.REASON_UNAVAILABLE());
        assertFalse(noHook.depositAvailable);
        assertEq(noHook.totalAssets, 100e6);

        BoundHook hook = new BoundHook(address(noMax));
        BareFeed price = new BareFeed();
        BareFeed seq = new BareFeed();
        seq.setAnswer(0);
        hook.setFeeds(address(price), address(seq));
        noMax.setHook(address(hook));
        VaultLens.Snapshot memory hooked = lens.snapshot(address(noMax));
        assertTrue(hooked.hookOk);
        assertTrue(hooked.sequencerOk);
        assertTrue(hooked.feed.ok);
        assertFalse(hooked.maxDepositKnown);
        assertEq(hooked.depositReason, lens.REASON_UNAVAILABLE());
        assertFalse(hooked.depositAvailable);
    }
}

contract PartialGuard {
    address public immutable VAULT;
    uint256 public epochStart;
    uint256 public movedThisEpoch;
    uint256 public epochMoveBps;

    constructor(address vault_) {
        VAULT = vault_;
        epochStart = block.timestamp;
        epochMoveBps = 2_500;
    }
}

contract PartialReporter {
    address public immutable VAULT;

    constructor(address vault_) {
        VAULT = vault_;
    }
}

contract BareTotalsVault {
    address public roleManager;
    address public guard;

    constructor(address guard_) {
        guard = guard_;
    }

    function setGuard(address next) external {
        guard = next;
        roleManager = address(new RolePin(address(this), next, address(0)));
    }

    function role_manager() external view returns (address) {
        return roleManager;
    }
}

contract NoMaxVault {
    address public hook;
    uint256 public totalAssets = 100e6;
    uint256 public totalSupply = 100e6;

    function setHook(address next) external {
        hook = next;
    }

    function asset() external pure returns (address) {
        return address(0xA11);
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

    function deposit_hook() external view returns (address) {
        return hook;
    }

    function deposit_limit() external pure returns (uint256) {
        return 1_000e6;
    }

    function strategy() external pure returns (address) {
        return address(0);
    }
}

contract GuardWithoutLastMove {
    address public immutable VAULT;
    uint256 public immutable epochStart;
    uint256 public movedThisEpoch;
    uint256 public epochMoveBps = 2_500;
    uint256 public cooldown = 1 hours;
    uint256 public minIdleBps = 2_000;

    constructor(address vault_) {
        VAULT = vault_;
        epochStart = block.timestamp;
    }

    function lastMove(address) external pure returns (uint256) {
        revert("lastMove");
    }
}

contract VaultWithoutMinimum {
    function asset() external pure returns (address) {
        return address(0xA11);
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
        return 80e6;
    }

    function totalDebt() external pure returns (uint256) {
        return 20e6;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return 1_000e6;
    }

    function strategy() external pure returns (address) {
        return address(0);
    }
}

contract AssetVault {
    address public immutable asset;

    constructor(address asset_) {
        asset = asset_;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return 1_000e6;
    }
}
