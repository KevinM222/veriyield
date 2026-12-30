// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {VerifyLiveSepolia} from "../script/VerifyLiveSepolia.s.sol";

// Same pin as LiveSepoliaForkTest. Cooldown has elapsed, the 12h report pace
// has not, and the epoch budget is already spent until assets grow or the
// epoch rolls.
uint256 constant KEEPER_FORK_BLOCK = 66_747_767;

/// @notice Constructor and custody checks. No RPC.
contract TestnetKeeperGuardTest is Test {
    function test_constructorRevertsOnMainnet() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        new TestnetKeeper(address(1), address(1), address(1), address(1));
    }

    function test_rejectsOtherChainsAndRefusesCustody() public {
        vm.chainId(1);
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        new TestnetKeeper(address(1), address(1), address(1), address(1));

        vm.chainId(999);
        vm.expectRevert(abi.encodeWithSelector(TestnetKeeper.WrongChain.selector, uint256(999)));
        new TestnetKeeper(address(1), address(1), address(1), address(1));

        vm.chainId(31337);
        TestnetKeeper keeper = new TestnetKeeper(address(1), address(1), address(1), address(1));
        (bool paid,) = address(keeper).call{value: 1}("");
        assertFalse(paid);
        (bool data,) = address(keeper).call{value: 1}(hex"1234");
        assertFalse(data);
        assertEq(address(keeper).balance, 0);
    }
}

/// @notice Keeper behavior against the live vault at the pinned block. No broadcast.
contract TestnetKeeperForkTest is Test {
    uint256 internal constant DEPOSIT = 1_000e6;

    VerifyLiveSepolia.Manifest internal live;
    TestnetKeeper internal keeper;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, KEEPER_FORK_BLOCK);
        assertEq(block.number, KEEPER_FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        live = new VerifyLiveSepolia().manifest();
        keeper = new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard);
        assertLt(address(keeper).code.length, 24_576);
        assertEq(IERC20(live.usdc).balanceOf(address(keeper)), 0);
    }

    function test_allocateRevertsUntilTimelockGrantsTheRole() public {
        vm.expectRevert(TestnetKeeper.NotAllocator.selector);
        keeper.allocate();

        (, bool allocated) = keeper.poke();
        assertFalse(allocated);
        assertEq(keeper.preview().allocateSkip, keeper.SKIP_NOT_ALLOCATOR());
    }

    function test_inCapMoveStaysInsideTheEpochAndIdleFloor() public {
        _grant();
        _deposit(makeAddr("lp"), DEPOSIT);

        TestnetVault vault = TestnetVault(live.vault);
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        uint256 assets = vault.totalAssets();
        uint256 debtBefore = vault.totalDebt();
        uint256 idleBefore = vault.totalIdle();
        uint256 movedBefore = guard.movedThisEpoch();
        uint256 budget = (assets * guard.epochMoveBps()) / BaseConstants.BPS;

        TestnetKeeper.Preview memory plan = keeper.preview();
        assertTrue(plan.canAllocate);
        assertGt(plan.targetDebt, plan.currentDebt);
        assertLe(plan.targetDebt - plan.currentDebt, budget - movedBefore);

        assertTrue(keeper.allocate());
        uint256 increase = vault.totalDebt() - debtBefore;
        assertGt(increase, 0);
        assertEq(vault.totalIdle(), idleBefore - increase);
        assertLe(guard.movedThisEpoch(), budget);
        assertGe(vault.totalIdle(), (assets * guard.minIdleBps()) / BaseConstants.BPS);
        assertGt(IERC20(live.aUsdc).balanceOf(live.strategy), 0);
        assertEq(IERC20(live.usdc).balanceOf(address(keeper)), 0);
        assertEq(vault.strategies(live.strategy).current_debt, plan.targetDebt);
    }

    function test_spentEpochNoOpsInsteadOfEpochMoveExceeded() public {
        _grant();
        _deposit(makeAddr("lp"), DEPOSIT);
        assertTrue(keeper.allocate());

        TestnetKeeper.Preview memory again = keeper.preview();
        assertFalse(again.canAllocate);
        assertEq(again.allocateSkip, keeper.SKIP_EPOCH());
        uint256 debt = TestnetVault(live.vault).totalDebt();
        assertFalse(keeper.allocate());
        assertEq(TestnetVault(live.vault).totalDebt(), debt);

        vm.expectRevert(AllocatorGuard.EpochMoveExceeded.selector);
        vm.prank(address(keeper));
        AllocatorGuard(live.allocatorGuard).setTargetDebt(live.strategy, again.currentDebt + 1, BaseConstants.MAX_LOSS_BPS);
    }

    function test_secondEpochStopsOnTheIdleFloor() public {
        _grant();
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        TestnetVault vault = TestnetVault(live.vault);
        uint256 firstEpoch = guard.epochStart() + BaseConstants.EPOCH;

        vm.warp(firstEpoch);
        assertTrue(keeper.allocate());
        uint256 assets = vault.totalAssets();
        uint256 minIdle = (assets * guard.minIdleBps()) / BaseConstants.BPS;
        assertGt(vault.totalIdle(), minIdle);

        vm.warp(firstEpoch + BaseConstants.EPOCH);
        assertTrue(keeper.allocate());
        assertEq(vault.totalIdle(), minIdle);
        assertGe(vault.totalIdle(), (vault.totalAssets() * guard.minIdleBps()) / BaseConstants.BPS);

        // Nothing is left above the floor, so the next call no-ops as IDLE_FLOOR
        // rather than trying a move the guard would reject.
        TestnetKeeper.Preview memory blocked = keeper.preview();
        assertFalse(blocked.canAllocate);
        assertEq(blocked.allocateSkip, keeper.SKIP_IDLE_FLOOR());
        uint256 debt = vault.totalDebt();
        assertFalse(keeper.allocate());
        assertEq(vault.totalDebt(), debt);
    }

    function test_cooldownNoOpsWhileEpochRoomRemains() public {
        _grant();
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        TestnetVault vault = TestnetVault(live.vault);
        vm.warp(guard.epochStart() + BaseConstants.EPOCH);

        uint256 current = vault.strategies(live.strategy).current_debt;
        vm.prank(address(keeper));
        guard.setTargetDebt(live.strategy, current + 1_000_000, BaseConstants.MAX_LOSS_BPS);

        TestnetKeeper.Preview memory plan = keeper.preview();
        assertFalse(plan.canAllocate);
        assertEq(plan.allocateSkip, keeper.SKIP_COOLDOWN());
        uint256 debt = vault.totalDebt();
        assertFalse(keeper.allocate());
        assertEq(vault.totalDebt(), debt);
    }

    function test_reportWaitsOutTooSoonThenBooksTheStrategy() public {
        TestnetKeeper.Preview memory early = keeper.preview();
        assertFalse(early.canReport);
        assertEq(early.reportSkip, keeper.SKIP_TOO_SOON());
        assertFalse(keeper.report());

        uint256 next = Reporter(live.reporter).lastReport(live.strategy) + BaseConstants.REPORT_INTERVAL;
        vm.warp(next);
        assertTrue(keeper.preview().canReport);
        assertTrue(keeper.report());
        assertEq(
            TestnetVault(live.vault).totalDebt(), TestnetDirectAaveStrategy(live.strategy).estimatedAssets()
        );
        assertFalse(keeper.report());
        assertEq(keeper.preview().reportSkip, keeper.SKIP_TOO_SOON());
    }

    function test_impairedStrategyReportsInsideThePace() public {
        TestnetVault vault = TestnetVault(live.vault);
        uint256 debt = vault.strategies(live.strategy).current_debt;
        vm.mockCall(
            live.strategy, abi.encodeWithSignature("estimatedAssets()"), abi.encode(debt > 3 ? debt - 3 : 0)
        );
        assertTrue(keeper.preview().canReport);
        assertTrue(keeper.report());
        vm.clearMockedCalls();
    }

    function test_repeatedPokesDoNotMoveTwice() public {
        _grant();
        _deposit(makeAddr("lp"), DEPOSIT);

        (bool reported, bool allocated) = keeper.poke();
        assertFalse(reported);
        assertTrue(allocated);
        uint256 debt = TestnetVault(live.vault).totalDebt();
        uint256 idle = TestnetVault(live.vault).totalIdle();

        (reported, allocated) = keeper.poke();
        assertFalse(reported);
        assertFalse(allocated);
        (reported, allocated) = keeper.poke();
        assertFalse(reported);
        assertFalse(allocated);
        assertEq(TestnetVault(live.vault).totalDebt(), debt);
        assertEq(TestnetVault(live.vault).totalIdle(), idle);
    }

    function test_pullsIdleBackToTheFloorAfterARedeem() public {
        _grant();
        address lp = makeAddr("lp");
        _deposit(lp, DEPOSIT);
        assertTrue(keeper.allocate());

        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        TestnetVault vault = TestnetVault(live.vault);
        // The epoch budget is spent and idle is still above the floor.
        // A profit would raise the budget with assets, so this uses a redeem,
        // which lowers idle without giving the epoch new room.
        assertEq(keeper.preview().allocateSkip, keeper.SKIP_EPOCH());
        uint256 idleBefore = vault.totalIdle();
        uint256 minBefore = (vault.totalAssets() * guard.minIdleBps()) / BaseConstants.BPS;
        assertGt(idleBefore, minBefore);
        // 5/4 is the exact 1/0.8 boundary. The extra unit crosses it after
        // integer rounding in the vault's asset and idle accounting.
        uint256 redeemAssets = ((idleBefore - minBefore) * 5) / 4 + 10_000;
        assertLt(redeemAssets, idleBefore);
        vm.prank(lp);
        vault.withdraw(redeemAssets, lp, lp, BaseConstants.MAX_LOSS_BPS);

        uint256 idle = vault.totalIdle();
        uint256 minIdle = (vault.totalAssets() * guard.minIdleBps()) / BaseConstants.BPS;
        assertLt(idle, minIdle);
        TestnetKeeper.Preview memory blocked = keeper.preview();
        assertFalse(blocked.canAllocate);
        assertEq(blocked.allocateSkip, keeper.SKIP_EPOCH());
        assertFalse(keeper.allocate());
        assertEq(vault.totalIdle(), idle);

        vm.warp(guard.epochStart() + BaseConstants.EPOCH);
        TestnetKeeper.Preview memory plan = keeper.preview();
        assertTrue(plan.canAllocate);
        assertLt(plan.targetDebt, plan.currentDebt);
        uint256 debtBefore = vault.totalDebt();
        assertTrue(keeper.allocate());
        assertLt(vault.totalDebt(), debtBefore);
        assertGt(vault.totalIdle(), idle);
        assertGe(vault.totalIdle() + 1, (vault.totalAssets() * guard.minIdleBps()) / BaseConstants.BPS);
        assertEq(IERC20(live.usdc).balanceOf(address(keeper)), 0);
        assertEq(address(keeper).balance, 0);
    }

    function test_callsRevertWhenChainBecomesMainnet() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        keeper.report();
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        keeper.poke();
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard);
    }

    function _grant() internal {
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        vm.prank(guard.TIMELOCK());
        guard.setAllocator(address(keeper), true);
        assertTrue(guard.allocators(address(keeper)));
    }

    function _deposit(address user, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", user, amount));
        require(ok, "faucet mint");
        vm.startPrank(user);
        IERC20(live.usdc).approve(live.vault, amount);
        TestnetVault(live.vault).deposit(amount, user);
        vm.stopPrank();
    }
}
