// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {Reporter} from "../src/Reporter.sol";
import {MockAggregator, MockYieldStrategy} from "./mocks/YearnMocks.sol";
import {YearnFork} from "./YearnFork.sol";
import {YearnHarness} from "./YearnHarness.sol";

contract YearnHandler is YearnFork {
    YearnHarness public immutable system;
    address public immutable strategy;
    IYearnVault public immutable vault;

    uint256 public pps;
    bool public ppsDroppedWithoutLoss;
    bool public strangerMoved;
    bool public epochBroken;
    bool public cooldownBroken;
    bool public idleFloorBroken;
    bool public aboveCap;
    bool public supplyDrift;
    uint256 public lossReports;

    constructor(YearnHarness system_, address alice_, address bob_, address stranger_) {
        system = system_;
        alice = alice_;
        bob = bob_;
        stranger = stranger_;
        strategy = system_.strategy();
        vault = IYearnVault(system_.vault());
        pps = vault.pricePerShare();
    }

    function deposit(uint256 amount, bool toBob) external {
        _fresh();
        address user = toBob ? bob : alice;
        amount = bound(amount, 1e6, 5_000e6);
        system.usdc().mint(user, amount);
        vm.startPrank(user);
        system.usdc().approve(address(vault), amount);
        try vault.deposit(amount, user) {} catch {}
        vm.stopPrank();
        _after(false);
    }

    function depositMax(bool toBob) external {
        _fresh();
        address user = toBob ? bob : alice;
        uint256 room = vault.maxDeposit(user);
        if (room == 0) return;
        system.usdc().mint(user, room);
        vm.startPrank(user);
        system.usdc().approve(address(vault), room);
        try vault.deposit(room, user) {} catch {}
        vm.stopPrank();
        _after(false);
    }

    function withdraw(uint256 amount, bool fromBob) external {
        address user = fromBob ? bob : alice;
        uint256 maxOut = vault.maxWithdraw(user);
        if (maxOut == 0) return;
        amount = bound(amount, 1, maxOut);
        vm.prank(user);
        try vault.withdraw(amount, user, user, BaseConstants.MAX_LOSS_BPS) {} catch {}
        _after(false);
    }

    function redeem(uint256 shares, bool fromBob) external {
        address user = fromBob ? bob : alice;
        uint256 balance = vault.balanceOf(user);
        if (balance == 0) return;
        shares = bound(shares, 1, balance);
        vm.prank(user);
        try vault.redeem(shares, user, user, 10_000) {} catch {}
        _after(false);
    }

    function allocate(uint256 target) external {
        _fresh();
        uint256 assets = vault.totalAssets();
        if (assets == 0) return;
        target = bound(target, 0, assets);
        AllocatorGuard guard = AllocatorGuard(system.allocatorGuard());
        uint256 last = guard.lastMove(strategy);
        uint256 nowTs = block.timestamp;
        vm.prank(system.allocator());
        try guard.setTargetDebt(strategy, target, BaseConstants.MAX_LOSS_BPS) {
            if (last != 0 && nowTs < last + BaseConstants.COOLDOWN) cooldownBroken = true;
            uint256 minIdle = (vault.totalAssets() * BaseConstants.MIN_IDLE_BPS) / BaseConstants.BPS;
            if (vault.totalIdle() < minIdle) idleFloorBroken = true;
            if (guard.movedThisEpoch() > (vault.totalAssets() * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS) {
                epochBroken = true;
            }
        } catch {}
        _after(false);
    }

    function strangerAllocate(uint256 target) external {
        uint256 before = vault.strategies(strategy).current_debt;
        target = bound(target, 0, vault.totalAssets() + 1);
        vm.prank(stranger);
        try AllocatorGuard(system.allocatorGuard()).setTargetDebt(strategy, target, BaseConstants.MAX_LOSS_BPS) {
            strangerMoved = true;
        } catch {}
        vm.prank(stranger);
        try vault.update_debt(strategy, target, BaseConstants.MAX_LOSS_BPS) {
            strangerMoved = true;
        } catch {}
        if (vault.strategies(strategy).current_debt != before) strangerMoved = true;
        _after(false);
    }

    function report(bool loss) external {
        _fresh();
        if (loss) {
            uint256 bal = IERC20(address(system.usdc())).balanceOf(strategy);
            if (bal > 1) MockYieldStrategy(strategy).realizeLoss(bal / 10);
        }
        uint256 nowTs = block.timestamp;
        if (nowTs < Reporter(system.reporter()).lastReport(strategy) + BaseConstants.REPORT_INTERVAL) {
            vm.warp(nowTs + BaseConstants.REPORT_INTERVAL);
            _fresh();
        }
        try Reporter(system.reporter()).reportStrategy(strategy) {
            if (loss) lossReports += 1;
        } catch {}
        _after(loss);
    }

    function stale() external {
        _stalePrice();
        _after(false);
    }

    function fresh() external {
        _fresh();
        _after(false);
    }

    function _fresh() internal {
        _freshFeeds();
    }

    function _after(bool lossOk) internal {
        uint256 next = vault.pricePerShare();
        if (pps != 0 && next + 1 < pps && !lossOk) ppsDroppedWithoutLoss = true;
        pps = next;
        if (vault.totalAssets() > OracleDepositHook(system.hook()).cap()) aboveCap = true;
        uint256 sum = _trackedSupply();
        if (sum != vault.totalSupply()) supplyDrift = true;
    }

    function _trackedSupply() internal view returns (uint256) {
        return vault.balanceOf(alice) + vault.balanceOf(bob) + vault.balanceOf(BaseConstants.BURN)
            + vault.balanceOf(address(vault)) + vault.balanceOf(strategy) + vault.balanceOf(system.sink());
    }
}

contract YearnInvariantTest is YearnFork {
    YearnHandler internal handler;

    function setUp() public {
        _fork();
        handler = new YearnHandler(harness, alice, bob, stranger);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.depositMax.selector;
        selectors[2] = handler.withdraw.selector;
        selectors[3] = handler.redeem.selector;
        selectors[4] = handler.allocate.selector;
        selectors[5] = handler.strangerAllocate.selector;
        selectors[6] = handler.report.selector;
        selectors[7] = handler.stale.selector;
        selectors[8] = handler.fresh.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function test_walkHitsDepositReportAllocateAndRedeem() public {
        handler.deposit(1_000e6, false);
        handler.allocate(type(uint256).max);
        handler.report(false);
        handler.redeem(type(uint256).max, false);
        invariant_assetsMatchIdlePlusDebt();
        invariant_supplyAddsUp();
        invariant_sharePriceDropsOnlyOnLoss();
        invariant_strangerCannotMoveDebt();
        invariant_epochCapHolds();
        invariant_cooldownHolds();
        invariant_idleFloorHolds();
        invariant_assetsStayUnderTheCap();
        invariant_feesStayAtLaunch();
    }

    function invariant_assetsMatchIdlePlusDebt() public view {
        IYearnVault vault = IYearnVault(harness.vault());
        assertEq(vault.totalAssets(), vault.totalIdle() + vault.totalDebt());
    }

    function invariant_supplyAddsUp() public view {
        assertFalse(handler.supplyDrift());
        IYearnVault vault = IYearnVault(harness.vault());
        uint256 sum = vault.balanceOf(alice) + vault.balanceOf(bob) + vault.balanceOf(BaseConstants.BURN)
            + vault.balanceOf(address(vault)) + vault.balanceOf(harness.strategy()) + vault.balanceOf(harness.sink());
        assertEq(sum, vault.totalSupply());
    }

    function invariant_sharePriceDropsOnlyOnLoss() public view {
        assertFalse(handler.ppsDroppedWithoutLoss());
    }

    function invariant_strangerCannotMoveDebt() public view {
        assertFalse(handler.strangerMoved());
    }

    function invariant_epochCapHolds() public view {
        assertFalse(handler.epochBroken());
    }

    function invariant_cooldownHolds() public view {
        assertFalse(handler.cooldownBroken());
    }

    function invariant_idleFloorHolds() public view {
        assertFalse(handler.idleFloorBroken());
    }

    function invariant_assetsStayUnderTheCap() public view {
        assertFalse(handler.aboveCap());
        IYearnVault vault = IYearnVault(harness.vault());
        assertLe(vault.totalAssets(), OracleDepositHook(harness.hook()).cap());
    }

    function invariant_depositsCloseWhenTheHookSaysSo() public view {
        IYearnVault vault = IYearnVault(harness.vault());
        OracleDepositHook hook = OracleDepositHook(harness.hook());
        uint256 maxIn = vault.maxDeposit(alice);
        if (vault.isShutdown() || !hook.launchUnpaused() || _paused(hook) || _stale() || vault.totalAssets() >= hook.cap()) {
            assertEq(maxIn, 0);
        }
    }

    function invariant_feesStayAtLaunch() public view {
        IStrategyControl strategy = IStrategyControl(harness.strategy());
        assertEq(strategy.performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertLe(strategy.performanceFee(), BaseConstants.MAX_PERFORMANCE_FEE_BPS);
        assertEq(strategy.performanceFeeRecipient(), harness.ownerSafe());
        assertEq(IYearnVault(harness.vault()).accountant(), address(0));
    }

    function _paused(OracleDepositHook hook) internal view returns (bool) {
        return hook.pausedUntil() != 0 && block.timestamp < hook.pausedUntil();
    }

    function _stale() internal view returns (bool) {
        (,,, uint256 updatedAt,) = MockAggregator(BaseConstants.USDC_USD_FEED).latestRoundData();
        return updatedAt == 0 || block.timestamp - updatedAt > BaseConstants.STALENESS;
    }
}
