// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";

/// @notice 100% investment, default withdraw queue, and Aave liquidity shortfall.
contract FullInvestTest is SystemTest {
    address internal bob;

    function setUp() public override {
        super.setUp();
        bob = makeAddr("bob");
    }

    function test_launchDefaultsInvestFullyAndUseTheStrategyQueue() public view {
        assertEq(BaseConstants.MIN_IDLE, 0);
        assertEq(BaseConstants.MIN_IDLE_BPS, 0);
        assertEq(BaseConstants.AAVE_CAP_BPS, 10_000);
        assertEq(BaseConstants.AAVE_CAP_ABS, BaseConstants.DEPOSIT_CAP);
        assertEq(vault().minimum_total_idle(), 0);
        assertEq(AllocatorGuard(guardAddr).minIdleBps(), 0);
        (, uint256 capAbs, uint256 capBps,) = AllocatorGuard(guardAddr).configs(strategyAddr);
        assertEq(capAbs, BaseConstants.DEPOSIT_CAP);
        assertEq(capBps, 10_000);
        assertTrue(vault().use_default_queue());
        address[] memory queue = vault().get_default_queue();
        assertEq(queue.length, 1);
        assertEq(queue[0], strategyAddr);
    }

    function test_fullWithdrawAndRedeemAtZeroMaxLossAfterFullInvestment() public {
        unpause();
        deposit(alice, 8_000e6);
        deposit(bob, 4_000e6);
        _investAll();

        assertLe(vault().totalIdle(), 2, "almost all assets should be in Aave");
        assertGt(vault().strategies(strategyAddr).current_debt, 0);

        uint256 aliceShares = vault().balanceOf(alice);
        uint256 aliceQuote = vault().convertToAssets(aliceShares);
        uint256 aliceBefore = IERC20(BaseConstants.USDC).balanceOf(alice);
        vm.prank(alice);
        uint256 aliceOut = vault().redeem(aliceShares, alice, alice, 0);
        assertEq(vault().balanceOf(alice), 0);
        assertGe(aliceOut + 2, aliceQuote, "redeem paid less than the quote");
        assertEq(IERC20(BaseConstants.USDC).balanceOf(alice), aliceBefore + aliceOut);

        uint256 bobMax = vault().maxWithdraw(bob);
        uint256 bobBefore = IERC20(BaseConstants.USDC).balanceOf(bob);
        vm.prank(bob);
        uint256 burned = vault().withdraw(bobMax, bob, bob, 0);
        assertGt(burned, 0);
        assertEq(vault().balanceOf(bob), 0);
        assertEq(IERC20(BaseConstants.USDC).balanceOf(bob), bobBefore + bobMax);
    }

    function test_partialWithdrawPullsAaveAndPaysInFull() public {
        unpause();
        deposit(alice, 8_000e6);
        _investAll();
        uint256 idle = vault().totalIdle();
        uint256 want = idle + 1_000e6;
        uint256 before = IERC20(BaseConstants.USDC).balanceOf(alice);
        vm.prank(alice);
        vault().withdraw(want, alice, alice, 0);
        assertEq(IERC20(BaseConstants.USDC).balanceOf(alice), before + want);
        assertGt(vault().balanceOf(alice), 0);
    }

    function test_aaveLiquidityShortfallRevertsAndDoesNotPayASilentLoss() public {
        unpause();
        deposit(alice, 8_000e6);
        _investAll();

        uint256 sharesBefore = vault().balanceOf(alice);
        uint256 usdcBefore = IERC20(BaseConstants.USDC).balanceOf(alice);
        uint256 assetsBefore = vault().totalAssets();

        // Aave cannot pay the strategy. A 0 max-loss withdraw must revert.
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveWithdraw.withdraw.selector),
            abi.encode(uint256(0))
        );
        vm.mockCall(BaseConstants.AAVE_POOL, abi.encodeWithSignature("withdraw(address,uint256,address)"), abi.encode(uint256(0)));

        uint256 want = vault().maxWithdraw(alice);
        if (want > vault().totalIdle()) {
            vm.prank(alice);
            vm.expectRevert();
            vault().withdraw(want, alice, alice, 0);
        }
        assertEq(vault().balanceOf(alice), sharesBefore);
        assertEq(IERC20(BaseConstants.USDC).balanceOf(alice), usdcBefore);
        assertEq(vault().totalAssets(), assetsBefore);
    }

    function _investAll() internal {
        for (uint256 i = 0; i < 8; ++i) {
            uint256 assets = vault().totalAssets();
            uint256 debt = vault().strategies(strategyAddr).current_debt;
            uint256 cap = assets; // 100% and capAbs is the deposit cap
            if (cap > BaseConstants.AAVE_CAP_ABS) cap = BaseConstants.AAVE_CAP_ABS;
            if (debt >= cap || vault().totalIdle() <= 1) break;
            uint256 room = (assets * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS;
            uint256 target = debt + room;
            if (target > cap) target = cap;
            uint256 idle = vault().totalIdle();
            if (target > debt + idle) target = debt + idle;
            if (target == debt) break;
            vm.prank(allocator);
            AllocatorGuard(guardAddr).setTargetDebt(strategyAddr, target, BaseConstants.MAX_LOSS_BPS);
            vm.warp(block.timestamp + BaseConstants.COOLDOWN + 1);
            vm.warp(block.timestamp + BaseConstants.EPOCH);
        }
        // Book supply rounding before the withdrawal assertions.
        try IStrategyControl(strategyAddr).lastTotalAssets() {} catch {}
    }
}

interface IAaveWithdraw {
    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
}
