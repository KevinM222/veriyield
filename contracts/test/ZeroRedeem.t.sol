// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";

/// @notice A pool withdraw that returns 0 must not burn vault shares for 0 assets.
/// Yearn's 3-arg redeem defaults maxLoss to 10,000. The strategy reverts on a
/// shortfall, so every withdraw and redeem overload leaves the shares in place.
contract ZeroRedeemTest is SystemTest {
    function test_zeroAaveReturnBurnsNoSharesOnAnyWithdrawOrRedeemOverload() public {
        unpause();
        deposit(alice, 8_000e6);
        _investAll();
        assertLe(vault().totalIdle(), 2);

        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("withdraw(address,uint256,address)"),
            abi.encode(uint256(0))
        );

        uint256 shares = vault().balanceOf(alice);
        uint256 assets = vault().convertToAssets(shares);
        uint256 usdcBefore = IERC20(BaseConstants.USDC).balanceOf(alice);
        address[] memory queue = new address[](1);
        queue[0] = strategyAddr;

        vm.prank(alice);
        vm.expectRevert();
        vault().withdraw(assets, alice, alice);

        vm.prank(alice);
        vm.expectRevert();
        vault().withdraw(assets, alice, alice, 0);

        vm.prank(alice);
        vm.expectRevert();
        vault().withdraw(assets, alice, alice, 10_000);

        vm.prank(alice);
        vm.expectRevert();
        vault().withdraw(assets, alice, alice, 0, queue);

        vm.prank(alice);
        vm.expectRevert();
        vault().withdraw(assets, alice, alice, 10_000, queue);

        // 3-arg redeem defaults maxLoss to 10,000. This is the silent-loss path.
        vm.prank(alice);
        vm.expectRevert();
        vault().redeem(shares, alice, alice);

        vm.prank(alice);
        vm.expectRevert();
        vault().redeem(shares, alice, alice, 0);

        vm.prank(alice);
        vm.expectRevert();
        vault().redeem(shares, alice, alice, 10_000);

        vm.prank(alice);
        vm.expectRevert();
        vault().redeem(shares, alice, alice, 10_000, queue);

        assertEq(vault().balanceOf(alice), shares);
        assertEq(IERC20(BaseConstants.USDC).balanceOf(alice), usdcBefore);
    }

    function _investAll() internal {
        for (uint256 i = 0; i < 8; ++i) {
            uint256 total = vault().totalAssets();
            uint256 debt = vault().strategies(strategyAddr).current_debt;
            if (debt >= total || vault().totalIdle() <= 1) break;
            uint256 room = (total * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS;
            uint256 target = debt + room;
            if (target > total) target = total;
            uint256 idle = vault().totalIdle();
            if (target > debt + idle) target = debt + idle;
            if (target == debt) break;
            vm.prank(allocator);
            AllocatorGuard(guardAddr).setTargetDebt(strategyAddr, target, BaseConstants.MAX_LOSS_BPS);
            vm.warp(block.timestamp + BaseConstants.COOLDOWN + 1);
            vm.warp(block.timestamp + BaseConstants.EPOCH);
        }
    }
}
