// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {CreSimThrowaway} from "../src/CreSimThrowaway.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {CreSimGuard} from "../src/libraries/CreSimGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {
    FallbackOnlySimProbe,
    FalseSimProbe,
    LongSimProbe,
    RevertingSimProbe,
    ShortSimProbe,
    TrueSimProbe
} from "./mocks/SimProbes.sol";

contract MockVault {
    uint256 public totalAssets;
    uint256 public debt;

    function set(uint256 assets, uint256 debt_) external {
        totalAssets = assets;
        debt = debt_;
    }

    function totalIdle() external view returns (uint256) {
        return totalAssets - debt;
    }

    function strategies(address) external view returns (uint256, uint256, uint256, uint256) {
        return (1, block.timestamp, debt, type(uint256).max);
    }

    function update_debt(address, uint256 target, uint256) external returns (uint256) {
        debt = target;
        return target;
    }
}

contract MockTwoKey {
    bool public twoKeyShutdown;

    function set(bool value) external {
        twoKeyShutdown = value;
    }
}

contract AllocatorGuardTest is Test {
    MockVault internal vault;
    MockTwoKey internal twoKey;
    AllocatorGuard internal guard;
    address internal allocator = makeAddr("allocator");
    address internal strategy = makeAddr("strategy");
    address internal timelock = makeAddr("timelock");

    function setUp() public {
        vault = new MockVault();
        twoKey = new MockTwoKey();
        guard = new AllocatorGuard(address(vault), address(twoKey), timelock, allocator, strategy);
    }

    function test_setAllocatorRejectsASimForwarder() public {
        CreSimThrowaway sim = new CreSimThrowaway(TestnetConstants.CRE_SIM_FORWARDER);
        vm.prank(timelock);
        vm.expectRevert(CreSimGuard.SimForwarder.selector);
        guard.proposeAllocator(address(sim));
        assertFalse(guard.allocators(address(sim)));
    }

    function test_setAllocatorIsFailClosedOnContractsAndAllowsEoas() public {
        address[] memory refused = new address[](5);
        refused[0] = address(new RevertingSimProbe());
        refused[1] = address(new ShortSimProbe());
        refused[2] = address(new LongSimProbe());
        refused[3] = address(new FallbackOnlySimProbe());
        refused[4] = address(new TrueSimProbe());
        for (uint256 i = 0; i < refused.length; ++i) {
            vm.prank(timelock);
            vm.expectRevert(CreSimGuard.SimForwarder.selector);
            guard.proposeAllocator(refused[i]);
            assertFalse(guard.allocators(refused[i]));
        }

        address honest = address(new FalseSimProbe());
        _addAllocator(honest);
        assertTrue(guard.allocators(honest));

        address keeper = makeAddr("keeper-eoa");
        _addAllocator(keeper);
        assertTrue(guard.allocators(keeper));
    }

    function _addAllocator(address who) internal {
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(address(twoKey));
        guard.confirmAllocator(who);
    }

    function testFuzz_setTargetDebt(uint128 assets, uint128 current, uint128 target, uint16 loss) public {
        uint256 assets_ = bound(assets, 0, 50_000e6);
        uint256 current_ = bound(current, 0, assets_);
        uint256 target_ = bound(target, 0, 80_000e6);
        uint256 loss_ = bound(loss, 0, 100);
        vault.set(assets_, current_);
        guard = new AllocatorGuard(address(vault), address(twoKey), timelock, allocator, strategy);

        bytes4 expected = _expected(assets_, current_, target_, loss_);
        vm.prank(allocator);
        if (expected != bytes4(0)) {
            vm.expectRevert(expected);
            guard.setTargetDebt(strategy, target_, loss_);
        } else {
            guard.setTargetDebt(strategy, target_, loss_);
            assertEq(vault.debt(), target_);
            uint256 idle = assets_ - target_;
            assertGe(idle, (assets_ * BaseConstants.MIN_IDLE_BPS) / BaseConstants.BPS);
        }
    }

    function testFuzz_cooldownAndEpoch(uint96 first, uint96 second) public {
        uint256 assets_ = 40_000e6;
        uint256 first_ = bound(first, 1e6, 5_000e6);
        uint256 second_ = bound(second, 1e6, 5_000e6);
        vault.set(assets_, 0);
        vm.prank(allocator);
        guard.setTargetDebt(strategy, first_, 0);

        vault.set(assets_, first_);
        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.CooldownActive.selector);
        guard.setTargetDebt(strategy, first_ + second_, 0);

        vm.warp(block.timestamp + 1 hours);
        uint256 budget = (assets_ * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS;
        vm.prank(allocator);
        if (first_ + second_ > budget) {
            vm.expectRevert(AllocatorGuard.EpochMoveExceeded.selector);
            guard.setTargetDebt(strategy, first_ + second_, 0);
        } else {
            guard.setTargetDebt(strategy, first_ + second_, 0);
            assertEq(vault.debt(), first_ + second_);
        }
    }

    function testFuzz_looseningRequiresTwoKey(
        uint128 capAbs,
        uint16 capBps,
        uint16 epochBps,
        uint16 idleBps,
        bool approve
    ) public {
        uint256 nextCap = bound(capAbs, 0, 100_000e6);
        uint256 nextBps = bound(capBps, 0, 10_000);
        uint256 nextEpoch = bound(epochBps, 0, 10_000);
        uint256 nextIdle = bound(idleBps, 0, 10_000);
        AllocatorGuard.Params memory params = AllocatorGuard.Params({
            strategy: strategy,
            approved: approve,
            capAbs: nextCap,
            capBps: nextBps,
            epochMoveBps: nextEpoch,
            cooldown: 1 hours,
            minIdleBps: nextIdle
        });
        bool loosening = nextCap > BaseConstants.AAVE_CAP_ABS || nextBps > BaseConstants.AAVE_CAP_BPS
            || nextEpoch > BaseConstants.EPOCH_MOVE_BPS || nextIdle < BaseConstants.MIN_IDLE_BPS;
        // Turning the launch strategy off is a tightening. `approve` false is not loosening.
        approve;
        vm.prank(timelock);
        if (loosening) {
            vm.expectRevert(AllocatorGuard.TwoKeyRequired.selector);
            guard.setParams(params);
            twoKey.set(true);
            vm.prank(timelock);
            guard.setParams(params);
            assertEq(guard.epochMoveBps(), nextEpoch);
        } else {
            guard.setParams(params);
            assertEq(guard.minIdleBps(), nextIdle);
        }
    }

    function test_raisingMaxLossNeedsTwoKeyAndALoweringDoesNot() public {
        vault.set(40_000e6, 0);
        (,,, uint256 lossCap) = guard.configs(strategy);
        assertEq(lossCap, BaseConstants.MAX_LOSS_BPS);

        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.LossTooHigh.selector);
        guard.setTargetDebt(strategy, 1_000e6, 11);

        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.TwoKeyRequired.selector);
        guard.setMaxLossBps(strategy, 100);

        twoKey.set(true);
        vm.prank(timelock);
        guard.setMaxLossBps(strategy, 100);
        (,,, lossCap) = guard.configs(strategy);
        assertEq(lossCap, 100);

        vm.prank(allocator);
        guard.setTargetDebt(strategy, 1_000e6, 100);
        assertEq(vault.debt(), 1_000e6);

        vault.set(40_000e6, 1_000e6);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.LossTooHigh.selector);
        guard.setTargetDebt(strategy, 2_000e6, 101);

        // 100 -> 50 is tighter. No two-key.
        twoKey.set(false);
        vm.prank(timelock);
        guard.setMaxLossBps(strategy, 50);
        (,,, lossCap) = guard.configs(strategy);
        assertEq(lossCap, 50);
    }

    function test_strangerCannotAllocate() public {
        vault.set(40_000e6, 0);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(AllocatorGuard.NotAllocator.selector);
        guard.setTargetDebt(strategy, 1_000e6, 0);
    }

    function _expected(uint256 assets_, uint256 current_, uint256 target_, uint256 loss_)
        internal
        pure
        returns (bytes4)
    {
        if (target_ == current_) return AllocatorGuard.NoChange.selector;
        if (target_ > BaseConstants.AAVE_CAP_ABS) return AllocatorGuard.AboveCapAbs.selector;
        if (target_ > (assets_ * BaseConstants.AAVE_CAP_BPS) / BaseConstants.BPS) {
            return AllocatorGuard.AboveCapBps.selector;
        }
        if (target_ > current_) {
            uint256 increase = target_ - current_;
            uint256 idle = assets_ - current_;
            if (increase > idle || idle - increase < (assets_ * BaseConstants.MIN_IDLE_BPS) / BaseConstants.BPS) {
                return AllocatorGuard.IdleFloor.selector;
            }
        }
        uint256 delta = target_ > current_ ? target_ - current_ : current_ - target_;
        if (delta + 0 > (assets_ * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS) {
            return AllocatorGuard.EpochMoveExceeded.selector;
        }
        if (loss_ > BaseConstants.MAX_LOSS_BPS) return AllocatorGuard.LossTooHigh.selector;
        return bytes4(0);
    }
}
