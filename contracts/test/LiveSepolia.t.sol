// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {VerifyLiveSepolia} from "../script/VerifyLiveSepolia.s.sol";

// Block 66,747,767 (timestamp 1,796,271,422). The USDC/USD round's updatedAt
// was 1,796,212,653 (age 58,769s, limit 90,000s), so maxDeposit was open.
// The allocator cooldown had already elapsed. Supply and assets were both
// 10 USDC, and every share was at the burn address.
uint256 constant LIVE_FORK_BLOCK = 66_747_767;

/// @notice Refuses to run the read-only checker on Base mainnet. No RPC.
contract VerifyLiveSepoliaGuardTest is Test {
    function test_refusesMainnetBeforeForking() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        VerifyLiveSepolia script = new VerifyLiveSepolia();
        vm.expectRevert(VerifyLiveSepolia.MainnetBlocked.selector);
        script.run();
    }
}

/// @notice User journey against the live vault, Aave pool, and Chainlink feed.
/// No broadcast. Each test forks the pinned block, so the Aave index does not move.
/// Helpers keep each function under the coverage compiler's stack limit.
contract LiveSepoliaForkTest is Test {
    uint256 internal constant DEPOSIT = 1_000e6;

    VerifyLiveSepolia.Manifest internal live;

    struct ExitQuote {
        uint256 ceiling;
        uint256 quote;
        uint256 partialShares;
        uint256 cashBefore;
    }

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, LIVE_FORK_BLOCK);
        assertEq(block.number, LIVE_FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        VerifyLiveSepolia script = new VerifyLiveSepolia();
        script.check();
        live = script.manifest();
        assertEq(TestnetVault(live.vault).balanceOf(BaseConstants.BURN), TestnetConstants.SEED);
        assertGt(TestnetVault(live.vault).maxDeposit(address(1)), 0);
    }

    function test_userDepositsReportsAndRedeems() public {
        address redeemer = _deposit(makeAddr("redeemer"));
        address withdrawer = _deposit(makeAddr("withdrawer"));

        _moveWithinEpochThenExceed();
        _report();

        _assertExitViews(redeemer);
        _assertExitViews(withdrawer);
        _assertWithdrawAboveCeilingReverts(redeemer);
        _redeemPartialThenRest(redeemer);
        _withdrawMaxThenDust(withdrawer);
        assertEq(TestnetVault(live.vault).balanceOf(BaseConstants.BURN), TestnetConstants.SEED);
    }

    function test_guardianPauseBlocksDepositsAndLeavesRedeemOpen() public {
        TestnetVault vault = TestnetVault(live.vault);
        address user = _deposit(makeAddr("paused-user"));
        assertGt(vault.maxDeposit(user), 0);

        vm.prank(live.guardian);
        GuardianModule(live.guardianModule).pauseDeposits();

        assertEq(vault.maxDeposit(user), 0);
        assertGt(OracleDepositHook(live.hook).pausedUntil(), block.timestamp);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vm.prank(user);
        vault.deposit(1e6, user);

        uint256 before = IERC20(live.usdc).balanceOf(user);
        uint256 shares = vault.maxRedeem(user);
        vm.prank(user);
        uint256 paid = vault.redeem(shares, user, user, BaseConstants.MAX_LOSS_BPS);
        assertEq(vault.balanceOf(user), 0);
        assertEq(IERC20(live.usdc).balanceOf(user), before + paid);
        assertApproxEqAbs(paid, DEPOSIT, 20);
    }

    function test_staleFeedMakesMaxDepositZero() public {
        TestnetVault vault = TestnetVault(live.vault);
        assertGt(vault.maxDeposit(address(1)), 0);
        assertEq(OracleDepositHook(live.hook).pausedUntil(), 0);

        (,,, uint256 updatedAt,) = IAggregatorV3(live.usdcUsdFeed).latestRoundData();
        vm.warp(updatedAt + BaseConstants.STALENESS);
        assertGt(vault.maxDeposit(address(1)), 0, "exactly 25h is still fresh");

        vm.warp(updatedAt + BaseConstants.STALENESS + 1);
        assertEq(vault.maxDeposit(address(1)), 0);
        address user = makeAddr("stale-user");
        _mint(user, 1e6);
        vm.startPrank(user);
        IERC20(live.usdc).approve(live.vault, 1e6);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1e6, user);
        vm.stopPrank();
    }

    function _assertExitViews(address user) internal view {
        TestnetVault vault = TestnetVault(live.vault);
        assertEq(vault.maxWithdraw(user), vault.convertToAssets(vault.balanceOf(user)));
        assertEq(vault.maxRedeem(user), vault.balanceOf(user));
    }

    function _assertWithdrawAboveCeilingReverts(address redeemer) internal {
        TestnetVault vault = TestnetVault(live.vault);
        uint256 ceiling = vault.maxWithdraw(redeemer);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vm.prank(redeemer);
        vault.withdraw(ceiling + 1, redeemer, redeemer, BaseConstants.MAX_LOSS_BPS);
        if (ceiling < DEPOSIT) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vm.prank(redeemer);
            vault.withdraw(DEPOSIT, redeemer, redeemer, BaseConstants.MAX_LOSS_BPS);
        }
    }

    function _redeemPartialThenRest(address redeemer) internal {
        TestnetVault vault = TestnetVault(live.vault);
        ExitQuote memory q;
        q.quote = vault.convertToAssets(vault.balanceOf(redeemer));
        q.partialShares = vault.balanceOf(redeemer) / 2;
        assertGt(q.partialShares, 0);
        q.cashBefore = IERC20(live.usdc).balanceOf(redeemer);

        vm.prank(redeemer);
        uint256 partialAssets = vault.redeem(q.partialShares, redeemer, redeemer, BaseConstants.MAX_LOSS_BPS);
        assertGt(partialAssets, 0);
        assertEq(vault.balanceOf(redeemer), DEPOSIT - q.partialShares);
        assertGt(vault.balanceOf(redeemer), 0);

        uint256 rest = vault.maxRedeem(redeemer);
        vm.prank(redeemer);
        uint256 restAssets = vault.redeem(rest, redeemer, redeemer, BaseConstants.MAX_LOSS_BPS);
        assertEq(vault.balanceOf(redeemer), 0);
        uint256 redeemed = IERC20(live.usdc).balanceOf(redeemer) - q.cashBefore;
        assertEq(redeemed, partialAssets + restAssets);
        assertApproxEqAbs(redeemed, q.quote, 20);
    }

    function _withdrawMaxThenDust(address withdrawer) internal {
        TestnetVault vault = TestnetVault(live.vault);
        uint256 withdrawQuote = vault.convertToAssets(vault.balanceOf(withdrawer));
        uint256 maxOut = vault.maxWithdraw(withdrawer);
        uint256 before = IERC20(live.usdc).balanceOf(withdrawer);
        vm.prank(withdrawer);
        vault.withdraw(maxOut, withdrawer, withdrawer, BaseConstants.MAX_LOSS_BPS);
        if (vault.balanceOf(withdrawer) > 0) {
            uint256 dust = vault.maxRedeem(withdrawer);
            vm.prank(withdrawer);
            vault.redeem(dust, withdrawer, withdrawer, BaseConstants.MAX_LOSS_BPS);
        }
        assertEq(vault.balanceOf(withdrawer), 0);
        assertApproxEqAbs(IERC20(live.usdc).balanceOf(withdrawer) - before, withdrawQuote, 20);
    }

    function _deposit(address user) internal returns (address) {
        _mint(user, DEPOSIT);
        TestnetVault vault = TestnetVault(live.vault);
        vm.startPrank(user);
        IERC20(live.usdc).approve(live.vault, DEPOSIT);
        uint256 shares = vault.deposit(DEPOSIT, user);
        vm.stopPrank();
        assertEq(shares, DEPOSIT);
        assertEq(vault.balanceOf(user), DEPOSIT);
        assertGt(vault.maxDeposit(user), 0);
        return user;
    }

    function _moveWithinEpochThenExceed() internal {
        _waitCooldown();
        uint256 move = 100e6;
        _assertEpochRoom(move);
        uint256 current = TestnetVault(live.vault).strategies(live.strategy).current_debt;
        uint256 idleBefore = TestnetVault(live.vault).totalIdle();
        _allocateMove(current, move);
        _assertAllocateBooks(current, idleBefore, move);
        _exceedEpoch();
    }

    function _waitCooldown() internal {
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        uint256 last = guard.lastMove(live.strategy);
        uint256 nowTs = vm.getBlockTimestamp();
        if (last != 0 && nowTs < last + guard.cooldown()) {
            vm.warp(last + guard.cooldown());
        }
    }

    function _assertEpochRoom(uint256 move) internal view {
        TestnetVault vault = TestnetVault(live.vault);
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        uint256 budget = (vault.totalAssets() * guard.epochMoveBps()) / BaseConstants.BPS;
        uint256 moved = guard.movedThisEpoch();
        assertGt(budget, moved, "epoch budget already spent");
        assertLe(move, budget - moved, "100 USDC is inside the 25% epoch room");
    }

    function _allocateMove(uint256 current, uint256 move) internal {
        vm.prank(live.allocator);
        AllocatorGuard(live.allocatorGuard).setTargetDebt(live.strategy, current + move, BaseConstants.MAX_LOSS_BPS);
    }

    function _assertAllocateBooks(uint256 current, uint256 idleBefore, uint256 move) internal view {
        TestnetVault vault = TestnetVault(live.vault);
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        assertEq(vault.strategies(live.strategy).current_debt, current + move);
        assertEq(vault.totalIdle(), idleBefore - move);
        assertGt(IERC20(live.aUsdc).balanceOf(live.strategy), 0);
        assertLe(guard.movedThisEpoch(), (vault.totalAssets() * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS);
    }

    function _exceedEpoch() internal {
        TestnetVault vault = TestnetVault(live.vault);
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        uint256 budgetNow = (vault.totalAssets() * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS;
        uint256 left = budgetNow - guard.movedThisEpoch();
        uint256 tooFar = vault.strategies(live.strategy).current_debt + left + 1;
        vm.expectRevert(AllocatorGuard.EpochMoveExceeded.selector);
        vm.prank(live.allocator);
        guard.setTargetDebt(live.strategy, tooFar, BaseConstants.MAX_LOSS_BPS);
    }

    function _report() internal {
        Reporter reporter = Reporter(live.reporter);
        uint256 next = reporter.lastReport(live.strategy) + BaseConstants.REPORT_INTERVAL;
        if (vm.getBlockTimestamp() < next) vm.warp(next);
        vm.prank(makeAddr("keeper"));
        reporter.reportStrategy(live.strategy);
        assertEq(
            TestnetVault(live.vault).totalDebt(), TestnetDirectAaveStrategy(live.strategy).estimatedAssets()
        );
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}
