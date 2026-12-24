// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";

// Fresh testnet system on the same pinned Base Sepolia block the keeper uses.
uint256 constant INVARIANT_FORK_BLOCK = 66_747_767;

/// @notice Fuzzer actor for one freshly deployed TestnetVault.
/// Foundry calls the external functions. Reverts are caught so the run keeps
/// going. The flags are what the invariant checks read.
contract TestnetHandler is Test {
    TestnetVault public vault;
    TestnetDirectAaveStrategy public strategy;
    OracleDepositHook public hook;
    GuardianModule public gm;
    AllocatorGuard public guard;
    Reporter public reporter;
    IERC20 public usdc;
    address public feed;
    address public alice;
    address public guardian;
    address public allocator;

    uint256 public pps;
    bool public ppsDroppedWithoutLoss;
    bool public redeemedAboveShare;
    bool public pauseOpen;
    bool public staleOpen;
    bool public idleFloorBroken;
    uint256 public calls;

    constructor(TestnetDeployment memory d, address alice_) {
        vault = TestnetVault(d.vault);
        strategy = TestnetDirectAaveStrategy(d.strategy);
        hook = OracleDepositHook(d.hook);
        gm = GuardianModule(d.guardianModule);
        guard = AllocatorGuard(d.allocatorGuard);
        reporter = Reporter(d.reporter);
        usdc = IERC20(TestnetConstants.USDC);
        feed = address(hook.priceFeed());
        alice = alice_;
        guardian = d.guardian;
        allocator = d.allocator;
        pps = vault.pricePerShare();
    }

    function deposit(uint256 amount) external {
        amount = bound(amount, 1e6, 2_000e6);
        _mint(alice, amount);
        _fresh();
        uint256 beforePps = vault.pricePerShare();
        vm.startPrank(alice);
        usdc.approve(address(vault), amount);
        try vault.deposit(amount, alice) {} catch {}
        vm.stopPrank();
        _pps(beforePps, false);
    }

    function redeem(uint256 sharesSeed) external {
        uint256 balance = vault.balanceOf(alice);
        if (balance <= 1) return;
        uint256 shares = bound(sharesSeed, 1, balance);
        uint256 quote = vault.convertToAssets(shares);
        uint256 beforePps = vault.pricePerShare();
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        try vault.redeem(shares, alice, alice, BaseConstants.MAX_LOSS_BPS) {
            uint256 paid = usdc.balanceOf(alice) - before;
            if (paid > quote) redeemedAboveShare = true;
        } catch {}
        _pps(beforePps, false);
    }

    /// @dev `seed` even uses 0 bps. Odd uses 10 bps. The amount is maxWithdraw.
    function withdrawMax(uint256 seed) external {
        uint256 maxOut = vault.maxWithdraw(alice);
        if (maxOut == 0) return;
        uint256 quote = vault.convertToAssets(vault.balanceOf(alice));
        uint256 bps = seed % 2 == 0 ? 0 : BaseConstants.MAX_LOSS_BPS;
        uint256 beforePps = vault.pricePerShare();
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        try vault.withdraw(maxOut, alice, alice, bps) {
            uint256 paid = usdc.balanceOf(alice) - before;
            if (paid > quote) redeemedAboveShare = true;
        } catch {}
        _pps(beforePps, false);
    }

    function pause(uint256) external {
        _fresh();
        uint256 beforePps = vault.pricePerShare();
        vm.prank(guardian);
        try gm.pauseDeposits() {
            if (vault.maxDeposit(alice) != 0) pauseOpen = true;
        } catch {}
        uint256 until = hook.pausedUntil();
        uint256 nowTs = vm.getBlockTimestamp();
        if (until > nowTs) vm.warp(until);
        _fresh();
        _pps(beforePps, false);
    }

    function stale(uint256) external {
        uint256 nowTs = vm.getBlockTimestamp();
        uint256 old = nowTs > 26 hours ? nowTs - 26 hours : 0;
        vm.mockCall(
            feed,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), old, old, uint80(1))
        );
        if (vault.maxDeposit(alice) != 0) staleOpen = true;
        vm.clearMockedCalls();
        _fresh();
    }

    function moveEpoch(uint256 targetSeed) external {
        uint256 assets = vault.totalAssets();
        if (assets == 0) return;
        uint256 current = vault.strategies(address(strategy)).current_debt;
        uint256 span = assets > current ? assets - current : 0;
        uint256 target = current + bound(targetSeed, 0, span);
        uint256 beforePps = vault.pricePerShare();
        vm.prank(allocator);
        try guard.setTargetDebt(address(strategy), target, BaseConstants.MAX_LOSS_BPS) {
            uint256 nowAssets = vault.totalAssets();
            if (nowAssets > 0 && vault.totalIdle() * BaseConstants.BPS < nowAssets * guard.minIdleBps()) {
                idleFloorBroken = true;
            }
        } catch {}
        _pps(beforePps, false);
    }

    function report(uint256) external {
        uint256 nowTs = vm.getBlockTimestamp();
        uint256 next = reporter.lastReport(address(strategy)) + BaseConstants.REPORT_INTERVAL;
        if (nowTs < next) vm.warp(next);
        _fresh();
        uint256 beforeAssets = vault.totalAssets();
        uint256 beforePps = vault.pricePerShare();
        try reporter.reportStrategy(address(strategy)) {
            _pps(beforePps, vault.totalAssets() < beforeAssets);
        } catch {
            _pps(beforePps, false);
        }
    }

    function _pps(uint256 beforePps, bool lossOk) internal {
        uint256 next = vault.pricePerShare();
        if (beforePps != 0 && next + 1 < beforePps && !lossOk) ppsDroppedWithoutLoss = true;
        pps = next;
        calls += 1;
    }

    function _fresh() internal {
        uint256 nowTs = vm.getBlockTimestamp();
        vm.mockCall(
            feed,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), nowTs, nowTs, uint80(1))
        );
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}

contract TestnetInvariantTest is Test, TestnetDeployer {
    TestnetHandler internal handler;
    TestnetVault internal vault;
    TestnetDirectAaveStrategy internal strategy;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, INVARIANT_FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        uint256 seed = TestnetConstants.SEED;
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), seed));
        require(ok, "seed mint");

        TestnetDeployment memory system = _deploy(
            address(this), makeAddr("inv-owner"), makeAddr("inv-guardian"), makeAddr("inv-allocator"), seed
        );
        address alice = makeAddr("inv-alice");
        handler = new TestnetHandler(system, alice);
        vault = TestnetVault(system.vault);
        strategy = TestnetDirectAaveStrategy(system.strategy);

        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.redeem.selector;
        selectors[2] = handler.withdrawMax.selector;
        selectors[3] = handler.pause.selector;
        selectors[4] = handler.stale.selector;
        selectors[5] = handler.moveEpoch.selector;
        selectors[6] = handler.report.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_sharePriceDropsOnlyOnReportedLoss() public view {
        assertFalse(handler.ppsDroppedWithoutLoss());
    }

    function invariant_redeemNeverExceedsShareValue() public view {
        assertFalse(handler.redeemedAboveShare());
    }

    function invariant_pauseAndStaleCloseDeposits() public view {
        assertFalse(handler.pauseOpen());
        assertFalse(handler.staleOpen());
    }

    function invariant_epochMoveKeepsTheIdleFloor() public view {
        assertFalse(handler.idleFloorBroken());
    }

    /// @notice One pass of every handler action, including a forced Aave loss report.
    function test_handlerWalksEveryAction() public {
        handler.deposit(1_000e6);
        handler.withdrawMax(0);
        handler.withdrawMax(1);
        handler.redeem(50e6);
        handler.moveEpoch(100e6);
        uint256 debt = vault.strategies(address(strategy)).current_debt;
        if (debt > 3) {
            vm.mockCall(
                address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(debt - 3)
            );
        }
        handler.report(1);
        vm.clearMockedCalls();
        handler.stale(1);
        handler.pause(1);

        assertFalse(handler.ppsDroppedWithoutLoss());
        assertFalse(handler.redeemedAboveShare());
        assertFalse(handler.pauseOpen());
        assertFalse(handler.staleOpen());
        assertFalse(handler.idleFloorBroken());
        assertGt(handler.calls(), 0);
    }
}

/// @notice Fuzzer for one v2 TestnetVault on the pinned Base Sepolia fork.
contract TestnetV2Handler is Test {
    TestnetVault public vault;
    TestnetDirectAaveStrategy public strategy;
    OracleDepositHook public hook;
    GuardianModule public gm;
    AllocatorGuard public guard;
    Reporter public reporter;
    IERC20 public usdc;
    address public feed;
    address public alice;
    address public guardian;
    address public allocator;

    uint256 public pps;
    bool public ppsDroppedWithoutLoss;
    bool public redeemedAboveShare;
    bool public pauseOpen;
    bool public staleOpen;
    bool public idleFloorBroken;
    bool public strangerShutdown;
    bool public reportMismatch;
    uint256 public calls;

    constructor(TestnetDeployment memory d, address alice_) {
        vault = TestnetVault(d.vault);
        strategy = TestnetDirectAaveStrategy(d.strategy);
        hook = OracleDepositHook(d.hook);
        gm = GuardianModule(d.guardianModule);
        guard = AllocatorGuard(d.allocatorGuard);
        reporter = Reporter(d.reporter);
        usdc = IERC20(TestnetConstants.USDC);
        feed = address(hook.priceFeed());
        alice = alice_;
        guardian = d.guardian;
        allocator = d.allocator;
        pps = vault.pricePerShare();
    }

    function deposit(uint256 amount) external {
        amount = bound(amount, 1e6, 2_000e6);
        _mint(alice, amount);
        _fresh();
        uint256 beforePps = vault.pricePerShare();
        vm.startPrank(alice);
        usdc.approve(address(vault), amount);
        try vault.deposit(amount, alice) {} catch {}
        vm.stopPrank();
        _pps(beforePps, false);
    }

    function redeem(uint256 sharesSeed) external {
        uint256 balance = vault.balanceOf(alice);
        if (balance <= 1) return;
        uint256 shares = bound(sharesSeed, 1, balance);
        uint256 quote = vault.convertToAssets(shares);
        uint256 beforePps = vault.pricePerShare();
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        try vault.redeem(shares, alice, alice, BaseConstants.MAX_LOSS_BPS) {
            if (usdc.balanceOf(alice) - before > quote) redeemedAboveShare = true;
        } catch {}
        _pps(beforePps, false);
    }

    function withdrawMax(uint256 seed) external {
        uint256 maxOut = vault.maxWithdraw(alice);
        if (maxOut == 0) return;
        uint256 quote = vault.convertToAssets(vault.balanceOf(alice));
        uint256 bps = seed % 2 == 0 ? 0 : BaseConstants.MAX_LOSS_BPS;
        uint256 beforePps = vault.pricePerShare();
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        try vault.withdraw(maxOut, alice, alice, bps) {
            if (usdc.balanceOf(alice) - before > quote) redeemedAboveShare = true;
        } catch {}
        _pps(beforePps, false);
    }

    function pause(uint256) external {
        _fresh();
        uint256 beforePps = vault.pricePerShare();
        vm.prank(guardian);
        try gm.pauseDeposits() {
            if (vault.maxDeposit(alice) != 0) pauseOpen = true;
        } catch {}
        uint256 until = hook.pausedUntil();
        uint256 nowTs = vm.getBlockTimestamp();
        if (until > nowTs) vm.warp(until);
        _fresh();
        _pps(beforePps, false);
    }

    function stale(uint256) external {
        uint256 nowTs = vm.getBlockTimestamp();
        uint256 old = nowTs > 26 hours ? nowTs - 26 hours : 0;
        vm.mockCall(
            feed,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), old, old, uint80(1))
        );
        if (vault.maxDeposit(alice) != 0) staleOpen = true;
        vm.clearMockedCalls();
        _fresh();
    }

    function moveEpoch(uint256 targetSeed) external {
        uint256 assets = vault.totalAssets();
        if (assets == 0) return;
        uint256 current = vault.strategies(address(strategy)).current_debt;
        uint256 span = assets > current ? assets - current : 0;
        uint256 target = current + bound(targetSeed, 0, span);
        uint256 beforePps = vault.pricePerShare();
        vm.prank(allocator);
        try guard.setTargetDebt(address(strategy), target, BaseConstants.MAX_LOSS_BPS) {
            uint256 nowAssets = vault.totalAssets();
            if (nowAssets > 0 && vault.totalIdle() * BaseConstants.BPS < nowAssets * guard.minIdleBps()) {
                idleFloorBroken = true;
            }
        } catch {}
        _checkReportMath();
        _pps(beforePps, false);
    }

    function report(uint256) external {
        _checkReportMath();
        uint256 nowTs = vm.getBlockTimestamp();
        uint256 nextAt = reporter.lastReport(address(strategy)) + BaseConstants.REPORT_INTERVAL;
        if (nowTs < nextAt) vm.warp(nextAt);
        _fresh();
        uint256 beforeAssets = vault.totalAssets();
        uint256 beforePps = vault.pricePerShare();
        try reporter.reportStrategy(address(strategy)) {
            _pps(beforePps, vault.totalAssets() < beforeAssets);
        } catch {
            _pps(beforePps, false);
        }
    }

    function emergency(uint256 seed) external {
        uint256 beforePps = vault.pricePerShare();
        vm.prank(alice);
        try strategy.shutdownStrategy() {
            strangerShutdown = true;
        } catch {}
        if (seed % 2 == 0) {
            vm.prank(guardian);
            try gm.shutdownStrategy(address(strategy)) {} catch {}
        } else if (strategy.isShutdown()) {
            uint256 book = IERC20(TestnetConstants.AUSDC).balanceOf(address(strategy));
            vm.prank(guardian);
            try gm.emergencyWithdraw(address(strategy), book) {} catch {}
        }
        _pps(beforePps, false);
    }

    function _checkReportMath() internal {
        uint256 booked = vault.strategies(address(strategy)).current_debt;
        uint256 live = strategy.estimatedAssets();
        (uint256 profit, uint256 loss) = strategy.report();
        bool matches = live >= booked ? profit == live - booked && loss == 0 : loss == booked - live && profit == 0;
        if (!matches) reportMismatch = true;
    }

    function _pps(uint256 beforePps, bool lossOk) internal {
        uint256 next = vault.pricePerShare();
        if (beforePps != 0 && next + 1 < beforePps && !lossOk) ppsDroppedWithoutLoss = true;
        pps = next;
        calls += 1;
    }

    function _fresh() internal {
        uint256 nowTs = vm.getBlockTimestamp();
        vm.mockCall(
            feed,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), nowTs, nowTs, uint80(1))
        );
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}

contract TestnetV2InvariantTest is Test, TestnetDeployer {
    TestnetV2Handler internal handler;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, INVARIANT_FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        uint256 seed = TestnetConstants.SEED;
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), seed));
        require(ok, "seed mint");

        TestnetDeployment memory system = _deploy(
            address(this),
            makeAddr("inv-owner"),
            makeAddr("inv-guardian"),
            makeAddr("inv-allocator"),
            seed,
            makeAddr("inv-proposer2")
        );
        handler = new TestnetV2Handler(system, makeAddr("inv-alice"));
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](8);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.redeem.selector;
        selectors[2] = handler.withdrawMax.selector;
        selectors[3] = handler.pause.selector;
        selectors[4] = handler.stale.selector;
        selectors[5] = handler.moveEpoch.selector;
        selectors[6] = handler.report.selector;
        selectors[7] = handler.emergency.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_sharePriceDropsOnlyOnReportedLoss() public view {
        assertFalse(handler.ppsDroppedWithoutLoss());
    }

    function invariant_redeemNeverExceedsShareValue() public view {
        assertFalse(handler.redeemedAboveShare());
    }

    function invariant_pauseAndStaleCloseDeposits() public view {
        assertFalse(handler.pauseOpen());
        assertFalse(handler.staleOpen());
    }

    function invariant_epochMoveKeepsTheIdleFloor() public view {
        assertFalse(handler.idleFloorBroken());
    }

    function invariant_reportMatchesBookedDelta() public view {
        assertFalse(handler.reportMismatch());
    }

    function invariant_strangerCannotShutTheStrategy() public view {
        assertFalse(handler.strangerShutdown());
    }

    /// @dev Booked debt must not exceed what the strategy can recover.
    function invariant_bookedDebtNeverExceedsRecoverable() public view {
        assertLe(handler.vault().totalDebt(), handler.strategy().estimatedAssets());
    }

    function test_handlerCoversV2Actions() public {
        handler.deposit(1_000e6);
        handler.withdrawMax(0);
        handler.withdrawMax(1);
        handler.redeem(50e6);
        handler.moveEpoch(100e6);
        handler.report(1);
        handler.stale(1);
        handler.pause(1);
        handler.emergency(0);
        handler.emergency(1);
        assertFalse(handler.ppsDroppedWithoutLoss());
        assertFalse(handler.redeemedAboveShare());
        assertFalse(handler.pauseOpen());
        assertFalse(handler.staleOpen());
        assertFalse(handler.idleFloorBroken());
        assertFalse(handler.reportMismatch());
        assertFalse(handler.strangerShutdown());
        assertGt(handler.calls(), 0);
    }
}
