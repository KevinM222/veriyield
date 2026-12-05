// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {TestnetMigrator} from "../src/testnet/TestnetMigrator.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {
    DrainVault,
    FalseReturnUSDC,
    FalseShareVault,
    FeeOnTransferUSDC,
    LocalLender,
    ReenteringVault
} from "./mocks/MigratorTokens.sol";
import {MockAggregator, MockUSDC} from "./mocks/YearnMocks.sol";

/// @notice Local v1/v2 {TestnetVault} pair on {MockUSDC}. The deposit hook is the
/// real {OracleDepositHook}. Nothing here is a deploy path.
abstract contract MigratorFixture is Test {
    uint256 internal constant SEED = 10e6;
    uint256 internal constant CAP = 50_000_000e6;

    MockUSDC internal usdc;
    TestnetVault internal v1;
    TestnetVault internal v2;
    TestnetMigrator internal migrator;
    LocalLender internal lender;
    OracleDepositHook internal hook;
    GuardianModule internal guardianModule;
    MockAggregator internal feed;
    address internal guardian;

    function _deployBare() internal {
        usdc = new MockUSDC();
        assertEq(usdc.decimals(), 6);
        address factory = address(uint160(uint256(keccak256("veriyield.fake.migrator.factory"))));
        v1 = new TestnetVault(address(usdc), address(this), factory);
        v2 = new TestnetVault(address(usdc), address(this), factory);
        lender = new LocalLender(address(usdc), address(v1));
        v1.add_strategy(address(lender), true);
        v1.update_max_debt_for_strategy(address(lender), type(uint256).max);
        _seed(v1);
        _seed(v2);
        migrator = new TestnetMigrator(address(v1), address(v2));
    }

    function _deployHook() internal {
        // Foundry starts at timestamp 1. The sequencer bypass subtracts 2 hours,
        // which must not underflow, and the price round has to be fresh.
        if (block.timestamp < 3 days) vm.warp(30 days);
        address owner = makeAddr("owner");
        guardian = makeAddr("guardian");
        address[] memory proposers = new address[](1);
        address[] memory executors = new address[](1);
        proposers[0] = owner;
        executors[0] = owner;
        address tl48 = address(new VeriYieldTimelock(60, proposers, executors, address(this), 60));
        address tl72 = address(new VeriYieldTimelock(60, proposers, executors, address(this), 60));
        guardianModule = new GuardianModule(owner, guardian, address(v2), tl48, tl72, address(this), true, false);
        TestnetSequencerBypass sequencer = new TestnetSequencerBypass();
        feed = new MockAggregator();
        feed.setRound(1, int256(BaseConstants.PRICE_DECIMALS), block.timestamp, block.timestamp, 1);
        hook = new OracleDepositHook(
            address(v2), address(guardianModule), tl48, address(feed), address(sequencer), CAP, true, true
        );
        guardianModule.setHook(address(hook));
        guardianModule.close();
        v2.set_deposit_hook(address(hook), false);
        assertGt(v2.maxDeposit(address(this)), 0);
    }

    function _seed(TestnetVault vault) internal {
        usdc.mint(address(this), SEED);
        usdc.approve(address(vault), SEED);
        vault.deposit(SEED, BaseConstants.BURN);
    }

    function _deposit(address user, uint256 amount) internal returns (uint256 shares) {
        usdc.mint(user, amount);
        vm.startPrank(user);
        usdc.approve(address(v1), amount);
        shares = v1.deposit(amount, user);
        vm.stopPrank();
    }

    function _approve(address user, uint256 amount) internal {
        vm.prank(user);
        v1.approve(address(migrator), amount);
    }

    function _pushIdle() internal {
        uint256 idle = v1.totalIdle();
        if (idle == 0) return;
        v1.update_debt(address(lender), v1.totalDebt() + idle, 0);
        assertEq(v1.totalIdle(), 0);
    }

    /// @dev Any redeem selector reverts with a distinct reason. An early migrator
    /// revert that is not this reason means redeem was not called.
    function _armRedeemTrap() internal {
        bytes memory reason = abi.encodeWithSignature("Error(string)", "redeem was called");
        vm.mockCallRevert(address(v1), bytes4(keccak256("redeem(uint256,address,address)")), reason);
        vm.mockCallRevert(address(v1), bytes4(keccak256("redeem(uint256,address,address,uint256)")), reason);
        vm.mockCallRevert(address(v1), bytes4(keccak256("redeem(uint256,address,address,uint256,address[])")), reason);
    }

    function _assertClean() internal view {
        assertEq(usdc.balanceOf(address(migrator)), 0, "migrator usdc");
        assertEq(v1.balanceOf(address(migrator)), 0, "migrator v1");
        assertEq(v2.balanceOf(address(migrator)), 0, "migrator v2");
        assertEq(usdc.allowance(address(migrator), address(v2)), 0, "migrator allowance");
    }
}

contract MigratorFakeTokenTest is MigratorFixture {
    address internal alice;
    address internal bob;
    address internal carol;

    function setUp() public {
        _deployBare();
        _deployHook();
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        carol = makeAddr("carol");
    }

    function test_mockUsdcIsSixDecimalsAndOpenMint() public {
        assertEq(usdc.decimals(), 6);
        address anyone = makeAddr("anyone");
        vm.prank(anyone);
        usdc.mint(anyone, 1);
        assertEq(usdc.balanceOf(anyone), 1);
    }

    function test_usersMigrateInSequenceAndInterleaved() public {
        _deposit(alice, 1_000e6);
        _deposit(bob, 400e6);
        _deposit(carol, 1);
        _approve(alice, type(uint256).max);
        _approve(bob, type(uint256).max);
        _approve(carol, type(uint256).max);
        _migratePartialThenCheckNeighbors();
        _migrateBobAll();
        _migrateDustThenAliceRest();
    }

    function _migratePartialThenCheckNeighbors() internal {
        uint256 bobV1 = v1.balanceOf(bob);
        uint256 carolV1 = v1.balanceOf(carol);
        vm.prank(alice);
        (uint256 assets, uint256 out) = migrator.migrate(250e6, 0, 250e6);
        assertEq(assets, 250e6);
        assertEq(out, 250e6);
        assertEq(v2.balanceOf(alice), 250e6);
        assertEq(v1.balanceOf(bob), bobV1);
        assertEq(v2.balanceOf(bob), 0);
        assertEq(v1.balanceOf(carol), carolV1);
        _assertClean();
    }

    function _migrateBobAll() internal {
        vm.prank(bob);
        (uint256 assets, uint256 out) = migrator.migrate(type(uint256).max, 100, 400e6);
        assertEq(assets, 400e6);
        assertEq(out, 400e6);
        assertEq(v1.balanceOf(bob), 0);
        assertEq(v2.balanceOf(alice), 250e6);
        _assertClean();
    }

    function _migrateDustThenAliceRest() internal {
        vm.prank(carol);
        (uint256 assets, uint256 out) = migrator.migrate(1, 0, 1);
        assertEq(assets, 1);
        assertEq(out, 1);
        assertEq(v1.balanceOf(carol), 0);

        vm.prank(alice);
        (assets, out) = migrator.migrate(1, 100, 1);
        assertEq(assets, 1);
        assertEq(out, 1);

        vm.prank(bob);
        vm.expectRevert(TestnetMigrator.ZeroShares.selector);
        migrator.migrate(type(uint256).max, 0, 1);
        assertEq(v2.balanceOf(bob), 400e6);

        uint256 aliceLeft = v1.balanceOf(alice);
        vm.prank(alice);
        (assets, out) = migrator.migrate(type(uint256).max, 50, aliceLeft);
        assertEq(assets, aliceLeft);
        assertEq(out, aliceLeft);
        assertEq(v1.balanceOf(alice), 0);
        assertEq(v2.balanceOf(alice), 1_000e6);
        assertEq(v2.balanceOf(bob), 400e6);
        assertEq(v2.balanceOf(carol), 1);
        assertEq(v2.balanceOf(alice) + v2.balanceOf(bob) + v2.balanceOf(carol), 1_000e6 + 400e6 + 1);
        assertEq(v2.convertToAssets(v2.balanceOf(alice)), 1_000e6);
        assertEq(v2.convertToAssets(v2.balanceOf(bob)), 400e6);
        _assertClean();
    }

    function test_oneWeiAndDustRoundTrip() public {
        _deposit(alice, 1);
        _approve(alice, 1);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(1, 0, 1);
        assertEq(got, 1);
        assertEq(out, 1);
        assertEq(v1.balanceOf(alice), 0);
        assertEq(v2.balanceOf(alice), 1);
        _assertClean();

        _deposit(bob, 1_000e6);
        _approve(bob, type(uint256).max);
        vm.prank(bob);
        (got, out) = migrator.migrate(1, 100, 1);
        assertEq(got, 1);
        assertEq(out, 1);
        assertEq(v1.balanceOf(bob), 1_000e6 - 1);

        vm.prank(bob);
        (got, out) = migrator.migrate(type(uint256).max, 0, 1);
        assertEq(got, 1_000e6 - 1);
        assertEq(out, 1_000e6 - 1);
        assertEq(v1.balanceOf(bob), 0);
        assertEq(v2.balanceOf(bob), 1_000e6);
        _assertClean();
    }

    function test_roundingWhenPricePerShareIsAboveOne() public {
        uint256 depositAmt = 1_000e6;
        _deposit(alice, depositAmt);
        _pushIdle();
        usdc.mint(address(lender), 250e6);
        v1.process_report(address(lender));
        assertGt(v1.pricePerShare(), 1e6);

        uint256 shares = v1.balanceOf(alice);
        uint256 full = v1.convertToAssets(shares);
        assertGt(full, depositAmt);

        _approve(alice, type(uint256).max);
        uint256 one = v1.convertToAssets(1);
        assertGe(one, 1);
        vm.prank(alice);
        (uint256 gotOne, uint256 outOne) = migrator.migrate(1, 0, 1);
        assertEq(gotOne, one);
        assertEq(outOne, gotOne);

        uint256 partialShares = v1.balanceOf(alice) / 3;
        uint256 previewPartial = v1.convertToAssets(partialShares);
        assertEq(previewPartial, partialShares * v1.totalAssets() / v1.totalSupply());
        if ((partialShares * v1.totalAssets()) % v1.totalSupply() != 0) {
            assertLt(previewPartial * v1.totalSupply(), partialShares * v1.totalAssets());
        }
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(partialShares, 0, 1);
        assertEq(got, previewPartial);
        assertEq(out, got, "v2 mints the assets v1 paid");
        _assertClean();

        uint256 leftShares = v1.balanceOf(alice);
        uint256 previewLeft = v1.convertToAssets(leftShares);
        vm.prank(alice);
        (uint256 got2, uint256 out2) = migrator.migrate(type(uint256).max, 100, 1);
        assertEq(got2, previewLeft);
        assertEq(out2, got2);
        assertEq(v1.balanceOf(alice), 0);
        assertEq(v2.balanceOf(alice), gotOne + got + got2);
        assertEq(v2.convertToAssets(v2.balanceOf(alice)), gotOne + got + got2);
        // Splitting a redeem rounds down. The migrator forwards exactly what v1 paid.
        assertApproxEqAbs(gotOne + got + got2, full, 2);
        _assertClean();
    }

    function test_profitReportedBeforeMigration() public {
        uint256 depositAmt = 800e6;
        _deposit(alice, depositAmt);
        _deposit(bob, depositAmt);
        _pushIdle();
        usdc.mint(address(lender), 200e6);
        v1.process_report(address(lender));
        assertGt(v1.pricePerShare(), 1e6);

        uint256 preview = v1.convertToAssets(v1.balanceOf(alice));
        assertGt(preview, depositAmt);
        uint256 bobShares = v1.balanceOf(bob);
        _approve(alice, type(uint256).max);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(type(uint256).max, 0, 1);
        assertEq(got, preview);
        assertEq(out, got);
        assertEq(v2.convertToAssets(out), got);
        assertEq(v1.balanceOf(bob), bobShares);
        assertEq(v2.balanceOf(bob), 0);
        _assertClean();
    }

    function test_lossReportedBeforeMigration() public {
        uint256 depositAmt = 1_000e6;
        _deposit(alice, depositAmt);
        _pushIdle();
        lender.skim(makeAddr("sink"), 500e6);
        v1.process_report(address(lender));
        assertLt(v1.pricePerShare(), 1e6);
        assertEq(v1.convertToAssets(1), 0);

        _approve(alice, type(uint256).max);
        uint256 room = v2.maxDeposit(alice);
        _armRedeemTrap();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.DepositUnavailable.selector, 0, room));
        migrator.migrate(1, 100, 1);
        vm.clearMockedCalls();
        assertEq(v1.balanceOf(alice), depositAmt);

        uint256 preview = v1.convertToAssets(v1.balanceOf(alice));
        assertLt(preview, depositAmt);
        assertGt(preview, 0);
        // maxLoss 0 still succeeds: the loss is already in the price. The vault pays that price in full.
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(type(uint256).max, 0, 1);
        assertEq(got, preview);
        assertEq(out, got);
        assertEq(v1.balanceOf(alice), 0);
        assertEq(v2.convertToAssets(out), got);
        _assertClean();
    }

    function test_maxLossBoundaries() public {
        _deposit(alice, 1_000e6);
        _approve(alice, type(uint256).max);

        _armRedeemTrap();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.MaxLoss.selector, 101));
        migrator.migrate(1_000e6, 101, 1);
        vm.clearMockedCalls();
        assertEq(v1.balanceOf(alice), 1_000e6);

        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(100e6, 0, 100e6);
        assertEq(got, 100e6);
        assertEq(out, 100e6);
        vm.prank(alice);
        (got, out) = migrator.migrate(100e6, 100, 100e6);
        assertEq(got, 100e6);
        assertEq(out, 100e6);
        assertEq(v1.balanceOf(alice), 800e6);
        _assertClean();
    }

    function test_oneWeiShortfallRespectsMaxLoss() public {
        _deposit(alice, 1_000e6);
        _pushIdle();
        lender.setShortWei(1);
        _approve(alice, type(uint256).max);
        uint256 shares = v1.balanceOf(alice);
        uint256 preview = v1.convertToAssets(shares);

        vm.prank(alice);
        vm.expectRevert(TestnetVault.TooMuchLoss.selector);
        migrator.migrate(type(uint256).max, 0, 1);
        assertEq(v1.balanceOf(alice), shares);
        _assertClean();

        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(type(uint256).max, 100, 1);
        assertEq(got, preview - 1);
        assertEq(out, got);
        assertEq(v1.balanceOf(alice), 0);
        assertEq(v2.convertToAssets(out), got);
        _assertClean();
    }

    /// @dev 100 bps of 99 wei rounds to 0, so a 1-wei shortfall still reverts in the vault.
    function test_oneWeiShortfallOnDustStillRevertsAtOneHundredBps() public {
        _deposit(alice, 99);
        _pushIdle();
        lender.setShortWei(1);
        _approve(alice, type(uint256).max);
        vm.prank(alice);
        vm.expectRevert(TestnetVault.TooMuchLoss.selector);
        migrator.migrate(type(uint256).max, 100, 1);
        assertEq(v1.balanceOf(alice), 99);
        _assertClean();
    }

    /// @dev 100 bps of 100 wei is 1 wei, so the same shortfall is accepted.
    function test_oneWeiShortfallFitsAtOneHundredAssets() public {
        _deposit(alice, 100);
        _pushIdle();
        lender.setShortWei(1);
        _approve(alice, type(uint256).max);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(type(uint256).max, 100, 1);
        assertEq(got, 99);
        assertEq(out, 99);
        assertEq(v2.balanceOf(alice), 99);
        _assertClean();
    }

    function test_minSharesOutBoundaries() public {
        _deposit(alice, 1_000e6);
        _approve(alice, type(uint256).max);

        _armRedeemTrap();
        vm.prank(alice);
        vm.expectRevert(TestnetMigrator.MinShares.selector);
        migrator.migrate(1_000e6, 10, 0);
        vm.clearMockedCalls();
        assertEq(v1.balanceOf(alice), 1_000e6);
        assertEq(v1.allowance(alice, address(migrator)), type(uint256).max);

        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(500e6, 10, 1);
        assertEq(got, 500e6);
        assertEq(out, 500e6);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.Slippage.selector, 500e6, 500e6 + 1));
        migrator.migrate(500e6, 10, 500e6 + 1);
        assertEq(v1.balanceOf(alice), 500e6);
        assertEq(v2.balanceOf(alice), 500e6);
        _assertClean();

        vm.prank(alice);
        (got, out) = migrator.migrate(type(uint256).max, 0, 500e6);
        assertEq(got, 500e6);
        assertEq(out, 500e6);
        assertEq(v1.balanceOf(alice), 0);
        _assertClean();
    }

    function test_pausedV2RevertsBeforeRedeem() public {
        _blockedDeposit(0);
    }

    function test_v2AtCapRevertsBeforeRedeem() public {
        _blockedDeposit(1);
    }

    function test_v2ShortOfCapRevertsBeforeRedeem() public {
        _blockedDeposit(2);
    }

    function test_staleFeedRevertsBeforeRedeem() public {
        _blockedDeposit(3);
    }

    function test_quoteMatchesMigrationAndDoesNotMoveTokens() public {
        _deposit(alice, 80e6);
        uint256 usdcBefore = usdc.balanceOf(alice);
        uint256 sharesBefore = v1.balanceOf(alice);
        (uint256 shareAmount, uint256 assets, uint256 room) = migrator.quote(alice, 30e6);
        assertEq(shareAmount, 30e6);
        assertEq(assets, 30e6);
        assertGe(room, assets);
        assertEq(usdc.balanceOf(alice), usdcBefore);
        assertEq(v1.balanceOf(alice), sharesBefore);

        (uint256 allShares, uint256 allAssets,) = migrator.quote(alice, type(uint256).max);
        assertEq(allShares, 80e6);
        assertEq(allAssets, 80e6);

        _approve(alice, type(uint256).max);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(30e6, 0, 30e6);
        assertEq(got, assets);
        assertEq(out, assets);
        _assertClean();
    }

    function test_donationsBeforeAndAfterStayPut() public {
        uint256 gift = 123_456;
        usdc.mint(address(migrator), gift);
        address donor = makeAddr("donor");
        _deposit(donor, 50e6);
        vm.prank(donor);
        v1.transfer(address(migrator), 7);

        usdc.mint(donor, 9);
        vm.startPrank(donor);
        usdc.approve(address(v2), 9);
        v2.deposit(9, donor);
        v2.transfer(address(migrator), 4);
        vm.stopPrank();

        _deposit(alice, 100e6);
        _approve(alice, type(uint256).max);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(type(uint256).max, 100, 1);
        assertEq(got, 100e6);
        assertEq(out, 100e6);
        assertEq(v2.balanceOf(alice), 100e6);
        assertEq(usdc.balanceOf(address(migrator)), gift);
        assertEq(v1.balanceOf(address(migrator)), 7);
        assertEq(v2.balanceOf(address(migrator)), 4);

        usdc.mint(address(migrator), 5);
        vm.prank(donor);
        v1.transfer(address(migrator), 1);
        vm.prank(donor);
        v2.transfer(address(migrator), 1);

        _deposit(bob, 20e6);
        _approve(bob, type(uint256).max);
        vm.prank(bob);
        (got, out) = migrator.migrate(type(uint256).max, 0, 1);
        assertEq(got, 20e6);
        assertEq(out, 20e6);
        assertEq(v2.balanceOf(bob), 20e6);
        assertEq(v2.balanceOf(alice), 100e6);
        assertEq(usdc.balanceOf(address(migrator)), gift + 5);
        assertEq(v1.balanceOf(address(migrator)), 8);
        assertEq(v2.balanceOf(address(migrator)), 5);
        assertEq(usdc.allowance(address(migrator), address(v2)), 0);
    }

    function test_feeOnTransferRevertsCleanly() public {
        FeeOnTransferUSDC fee = new FeeOnTransferUSDC();
        (TestnetVault a, TestnetVault b, TestnetMigrator m) = _barePair(address(fee));
        uint256 seed = 1_000e6;
        fee.mint(address(this), seed * 2);
        fee.approve(address(a), seed);
        a.deposit(seed, BaseConstants.BURN);
        fee.approve(address(b), seed);
        b.deposit(seed, BaseConstants.BURN);

        uint256 amount = 100e6;
        fee.mint(alice, amount);
        vm.startPrank(alice);
        fee.approve(address(a), amount);
        a.deposit(amount, alice);
        uint256 shares = a.balanceOf(alice);
        a.approve(address(m), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(fee)));
        m.migrate(type(uint256).max, 100, 1);
        vm.stopPrank();

        assertEq(a.balanceOf(alice), shares);
        assertEq(b.balanceOf(alice), 0);
        assertEq(fee.balanceOf(address(m)), 0);
        assertEq(a.balanceOf(address(m)), 0);
        assertEq(b.balanceOf(address(m)), 0);
    }

    function test_falseReturnRevertsCleanly() public {
        FalseReturnUSDC token = new FalseReturnUSDC();
        (TestnetVault a, TestnetVault b, TestnetMigrator m) = _barePair(address(token));
        uint256 seed = 1_000e6;
        token.mint(address(this), seed * 2);
        token.approve(address(a), seed);
        a.deposit(seed, BaseConstants.BURN);
        token.approve(address(b), seed);
        b.deposit(seed, BaseConstants.BURN);

        uint256 amount = 25e6;
        token.mint(alice, amount);
        vm.startPrank(alice);
        token.approve(address(a), amount);
        a.deposit(amount, alice);
        uint256 shares = a.balanceOf(alice);
        a.approve(address(m), shares);
        vm.stopPrank();

        token.setFail(true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        m.migrate(shares, 100, 1);
        assertEq(a.balanceOf(alice), shares);
        assertEq(b.balanceOf(alice), 0);
        assertEq(token.balanceOf(address(m)), 0);
        assertEq(token.balanceOf(alice), 0);
    }

    function test_falseShareTransferRevertsBeforeRedeem() public {
        FalseShareVault fake = new FalseShareVault(address(usdc));
        fake.setBalance(alice, 10e6);
        TestnetMigrator m = new TestnetMigrator(address(fake), address(v2));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(fake)));
        m.migrate(10e6, 1, 1);
        assertEq(fake.redeemCalls(), 0);
        assertEq(fake.balanceOf(alice), 10e6);
        assertEq(v2.balanceOf(alice), 0);
        assertEq(usdc.balanceOf(address(m)), 0);
    }

    function test_reentrancyOnShareTransferReverts() public {
        ReenteringVault fake = new ReenteringVault(address(usdc));
        fake.setBalance(alice, 10e6);
        TestnetMigrator m = new TestnetMigrator(address(fake), address(v2));
        fake.setMigrator(address(m));
        vm.prank(alice);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        m.migrate(10e6, 1, 1);
        assertEq(fake.redeemCalls(), 0);
        assertEq(fake.balanceOf(alice), 10e6);
        assertEq(v2.balanceOf(alice), 0);
        _assertClean();
    }

    function test_wrongChainReverts() public {
        uint256[4] memory bad = [uint256(1), 10, 8453, 11155111];
        for (uint256 i = 0; i < bad.length; i++) {
            vm.chainId(bad[i]);
            vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.WrongChain.selector, bad[i]));
            new TestnetMigrator(address(v1), address(v2));
            vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.WrongChain.selector, bad[i]));
            migrator.quote(alice, 1);
            vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.WrongChain.selector, bad[i]));
            vm.prank(alice);
            migrator.migrate(1, 0, 1);
        }

        vm.chainId(84532);
        vm.expectRevert(TestnetMigrator.ZeroShares.selector);
        migrator.quote(alice, type(uint256).max);

        _deposit(alice, 5e6);
        _approve(alice, 5e6);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(5e6, 0, 5e6);
        assertEq(got, 5e6);
        assertEq(out, 5e6);
        vm.chainId(31337);
        _assertClean();
    }

    function test_fakeVaultAttemptCannotDrainDonations() public {
        uint256 donated = 50e6;
        usdc.mint(address(migrator), donated);
        address attacker = makeAddr("attacker");
        DrainVault fakeV1 = new DrainVault(address(usdc), attacker, donated);
        DrainVault fakeV2 = new DrainVault(address(usdc), attacker, donated);

        vm.prank(attacker);
        (bool ok,) = address(migrator)
            .call(
                abi.encodeWithSignature(
                    "migrate(address,address,uint256,uint256,uint256)",
                    address(fakeV1),
                    address(fakeV2),
                    donated,
                    uint256(1),
                    uint256(1)
                )
            );
        assertTrue(!ok);
        assertEq(usdc.balanceOf(address(migrator)), donated);
        assertEq(usdc.balanceOf(attacker), 0);

        vm.prank(attacker);
        vm.expectRevert(TestnetMigrator.ZeroShares.selector);
        migrator.migrate(type(uint256).max, 1, 1);
        assertEq(usdc.balanceOf(attacker), 0);
        assertEq(usdc.balanceOf(address(migrator)), donated);

        vm.expectRevert(TestnetMigrator.BadVault.selector);
        new TestnetMigrator(address(v1), address(v1));
        vm.expectRevert();
        new TestnetMigrator(makeAddr("eoa"), address(v2));

        TestnetVault otherAsset = new TestnetVault(address(new MockUSDC()), address(this), v1.factory());
        vm.expectRevert(
            abi.encodeWithSelector(TestnetMigrator.AssetMismatch.selector, address(usdc), otherAsset.asset())
        );
        new TestnetMigrator(address(v1), address(otherAsset));

        assertEq(migrator.v1(), address(v1));
        assertEq(migrator.v2(), address(v2));
        assertEq(usdc.balanceOf(address(migrator)), donated);
    }

    function test_noAllowanceRevertsBeforeRedeem() public {
        _deposit(alice, 10e6);
        _armRedeemTrap();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(migrator), 0, 10e6)
        );
        migrator.migrate(10e6, 0, 1);
        assertEq(v1.balanceOf(alice), 10e6);
        _assertClean();
    }

    function test_shortAllowanceReverts() public {
        _deposit(alice, 10e6);
        _approve(alice, 10e6 - 1);
        _armRedeemTrap();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(migrator), 10e6 - 1, 10e6)
        );
        migrator.migrate(10e6, 100, 1);
        assertEq(v1.balanceOf(alice), 10e6);
        assertEq(v1.allowance(alice, address(migrator)), 10e6 - 1);
    }

    function test_exactAllowanceIsConsumed() public {
        _deposit(alice, 100e6);
        _approve(alice, 40e6);
        vm.prank(alice);
        migrator.migrate(40e6, 0, 40e6);
        assertEq(v1.allowance(alice, address(migrator)), 0);
        assertEq(v1.balanceOf(alice), 60e6);
        assertEq(v2.balanceOf(alice), 40e6);

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(migrator), 0, 60e6)
        );
        migrator.migrate(60e6, 0, 1);
        assertEq(v1.balanceOf(alice), 60e6);
        _assertClean();
    }

    function test_revokedAllowanceReverts() public {
        _deposit(alice, 15e6);
        _approve(alice, type(uint256).max);
        _approve(alice, 0);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(migrator), 0, 15e6)
        );
        migrator.migrate(15e6, 0, 1);
        assertEq(v1.balanceOf(alice), 15e6);
    }

    function test_approvalToSomeoneElseDoesNotMoveShares() public {
        _deposit(alice, 10e6);
        _deposit(bob, 4e6);
        vm.prank(alice);
        v1.approve(bob, type(uint256).max);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(migrator), 0, 10e6)
        );
        migrator.migrate(10e6, 0, 1);

        _approve(bob, type(uint256).max);
        vm.prank(bob);
        migrator.migrate(type(uint256).max, 0, 4e6);
        assertEq(v1.balanceOf(alice), 10e6);
        assertEq(v2.balanceOf(alice), 0);
        assertEq(v1.balanceOf(bob), 0);
        assertEq(v2.balanceOf(bob), 4e6);
        _assertClean();
    }

    function test_maxSharesNeedsAllowanceForTheBalanceNotForUintMax() public {
        _deposit(alice, 12e6);
        _approve(alice, 12e6 - 1);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(migrator), 12e6 - 1, 12e6)
        );
        migrator.migrate(type(uint256).max, 0, 1);

        _approve(alice, 12e6);
        vm.prank(alice);
        (uint256 got, uint256 out) = migrator.migrate(type(uint256).max, 100, 12e6);
        assertEq(got, 12e6);
        assertEq(out, 12e6);
        assertEq(v1.allowance(alice, address(migrator)), 0);
        _assertClean();
    }

    function test_maxAllowanceCoversPartialThenFull() public {
        _deposit(alice, 90e6);
        _approve(alice, type(uint256).max);
        vm.startPrank(alice);
        migrator.migrate(20e6, 0, 20e6);
        migrator.migrate(type(uint256).max, 100, 70e6);
        vm.stopPrank();
        assertEq(v1.balanceOf(alice), 0);
        assertEq(v2.balanceOf(alice), 90e6);
        assertEq(v1.allowance(alice, address(migrator)), type(uint256).max);
        _assertClean();
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_twoUsersPartialThenFull(uint256 amtA, uint256 amtB, uint256 partA, uint256 lossBps) public {
        amtA = bound(amtA, 2, 500_000e6);
        amtB = bound(amtB, 1, 500_000e6);
        lossBps = bound(lossBps, 0, 100);
        _deposit(alice, amtA);
        _deposit(bob, amtB);
        uint256 sharesA = v1.balanceOf(alice);
        partA = bound(partA, 1, sharesA - 1);
        uint256 previewA = v1.convertToAssets(partA);
        uint256 previewB = v1.convertToAssets(v1.balanceOf(bob));
        vm.assume(previewA > 0 && previewB > 0);

        _approve(alice, type(uint256).max);
        _approve(bob, type(uint256).max);
        uint256 bobBefore = v1.balanceOf(bob);
        vm.prank(alice);
        (uint256 gotA, uint256 outA) = migrator.migrate(partA, lossBps, 1);
        assertEq(v1.balanceOf(bob), bobBefore);
        assertEq(v2.balanceOf(bob), 0);
        vm.prank(bob);
        (uint256 gotB, uint256 outB) = migrator.migrate(type(uint256).max, lossBps, 1);
        assertEq(gotA, previewA);
        assertEq(outA, gotA);
        assertEq(gotB, previewB);
        assertEq(outB, gotB);
        assertEq(v2.balanceOf(alice), gotA);
        assertEq(v2.balanceOf(bob), gotB);
        assertEq(outA + outB, gotA + gotB);

        uint256 left = v1.balanceOf(alice);
        if (left > 0) {
            uint256 previewLeft = v1.convertToAssets(left);
            if (previewLeft > 0) {
                vm.prank(alice);
                (uint256 gotRest, uint256 outRest) = migrator.migrate(type(uint256).max, lossBps, 1);
                assertEq(gotRest, previewLeft);
                assertEq(outRest, gotRest);
                assertEq(v2.balanceOf(alice), gotA + gotRest);
            }
        }
        assertEq(v1.balanceOf(bob), 0);
        _assertClean();
    }

    /// @dev `kind` 0 pause, 1 cap with no room, 2 cap with a short room, 3 stale feed.
    function _blockedDeposit(uint256 kind) internal {
        _deposit(alice, 1_000e6);
        _approve(alice, type(uint256).max);
        uint256 shares = v1.balanceOf(alice);
        uint256 assetsBefore = v1.totalAssets();
        uint256 preview = v1.convertToAssets(shares);
        uint256 room;
        if (kind == 0) {
            vm.prank(guardian);
            guardianModule.pauseDeposits();
            room = 0;
        } else if (kind == 1) {
            uint256 atCap = v2.totalAssets();
            vm.prank(guardian);
            guardianModule.lowerCap(atCap);
            room = 0;
        } else if (kind == 2) {
            room = preview / 2;
            uint256 shortCap = v2.totalAssets() + room;
            vm.prank(guardian);
            guardianModule.lowerCap(shortCap);
        } else {
            feed.setRound(1, int256(BaseConstants.PRICE_DECIMALS), 1, block.timestamp - BaseConstants.STALENESS - 1, 1);
            room = 0;
        }
        assertEq(v2.maxDeposit(alice), room);
        assertGt(preview, room);

        _armRedeemTrap();
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.DepositUnavailable.selector, preview, room));
        migrator.quote(alice, shares);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.DepositUnavailable.selector, preview, room));
        migrator.migrate(shares, 10, 1);

        assertEq(v1.balanceOf(alice), shares);
        assertEq(v1.totalAssets(), assetsBefore);
        assertEq(v2.balanceOf(alice), 0);
        _assertClean();
    }

    function _barePair(address asset) internal returns (TestnetVault a, TestnetVault b, TestnetMigrator m) {
        address factory = address(uint160(uint256(keccak256("veriyield.fake.migrator.factory"))));
        a = new TestnetVault(asset, address(this), factory);
        b = new TestnetVault(asset, address(this), factory);
        m = new TestnetMigrator(address(a), address(b));
    }
}

/// @notice Foundry calls {deposit}, {migrate}, and {migrateAll}. Reverts are caught.
/// The flags are what the invariant reads.
contract MigratorHandler is Test {
    uint256 internal constant USERS = 4;

    MockUSDC public usdc;
    TestnetVault public v1;
    TestnetVault public v2;
    TestnetMigrator public migrator;
    address[4] public users;

    uint256 public totalRedeemed;
    uint256 public totalMinted;
    uint256 public calls;
    bool public tookOther;
    bool public leftResidue;
    mapping(address => uint256) public mintedFor;

    constructor(
        MockUSDC usdc_,
        TestnetVault v1_,
        TestnetVault v2_,
        TestnetMigrator migrator_,
        address[4] memory users_
    ) {
        usdc = usdc_;
        v1 = v1_;
        v2 = v2_;
        migrator = migrator_;
        users = users_;
    }

    function deposit(uint256 userSeed, uint256 amount) external {
        address user = users[userSeed % USERS];
        amount = bound(amount, 1, 250_000e6);
        usdc.mint(user, amount);
        vm.startPrank(user);
        usdc.approve(address(v1), amount);
        v1.approve(address(migrator), type(uint256).max);
        try v1.deposit(amount, user) {} catch {}
        vm.stopPrank();
    }

    function migrateAll(uint256 userSeed) external {
        migrate(userSeed, type(uint256).max, 0);
    }

    function migrate(uint256 userSeed, uint256 shareSeed, uint256 lossSeed) public {
        address user = users[userSeed % USERS];
        uint256 bal = v1.balanceOf(user);
        if (bal == 0) return;
        uint256 shares;
        if (shareSeed == type(uint256).max || shareSeed % 7 == 0) shares = type(uint256).max;
        else shares = bound(shareSeed, 1, bal);
        uint256 moving = shares == type(uint256).max ? bal : shares;
        if (v1.convertToAssets(moving) == 0) return;

        uint256 maxLoss = lossSeed % 101;
        uint256[4] memory v2Before;
        uint256[4] memory v1Before;
        for (uint256 i = 0; i < USERS; i++) {
            v2Before[i] = v2.balanceOf(users[i]);
            v1Before[i] = v1.balanceOf(users[i]);
        }

        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        try migrator.migrate(shares, maxLoss, 1) returns (uint256 assets, uint256 out) {
            vm.stopPrank();
            calls += 1;
            totalRedeemed += assets;
            totalMinted += out;
            mintedFor[user] += out;
            if (v2.balanceOf(user) != v2Before[userSeed % USERS] + out) tookOther = true;
            if (out != assets) tookOther = true;
            for (uint256 i = 0; i < USERS; i++) {
                if (users[i] == user) continue;
                if (v2.balanceOf(users[i]) != v2Before[i]) tookOther = true;
                if (v1.balanceOf(users[i]) != v1Before[i]) tookOther = true;
            }
            if (
                usdc.balanceOf(address(migrator)) != 0 || v1.balanceOf(address(migrator)) != 0
                    || v2.balanceOf(address(migrator)) != 0
            ) {
                leftResidue = true;
            }
            if (usdc.allowance(address(migrator), address(v2)) != 0) leftResidue = true;
        } catch {
            vm.stopPrank();
        }
    }
}

contract MigratorFakeTokenInvariant is MigratorFixture {
    MigratorHandler internal handler;

    function setUp() public {
        _deployBare();
        address[4] memory users = [makeAddr("h0"), makeAddr("h1"), makeAddr("h2"), makeAddr("h3")];
        handler = new MigratorHandler(usdc, v1, v2, migrator, users);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = MigratorHandler.deposit.selector;
        selectors[1] = MigratorHandler.migrate.selector;
        selectors[2] = MigratorHandler.migrateAll.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function test_handlerWalksSequenceAndDust() public {
        handler.deposit(0, 1_000e6);
        handler.deposit(1, 1);
        handler.deposit(2, 50e6);
        handler.deposit(3, 7);
        handler.migrate(0, 400e6, 0);
        handler.migrateAll(1);
        handler.migrate(2, type(uint256).max, 100);
        handler.migrate(3, 1, 100);
        handler.migrateAll(0);
        handler.migrateAll(3);
        assertGt(handler.calls(), 0);
        assertEq(handler.totalMinted(), handler.totalRedeemed());
        invariant_migratorHoldsNothing();
        invariant_noUserTakesAnother();
        invariant_v2SharesMatchRedeemedAssets();
    }

    function invariant_migratorHoldsNothing() public view {
        assertEq(usdc.balanceOf(address(migrator)), 0);
        assertEq(v1.balanceOf(address(migrator)), 0);
        assertEq(v2.balanceOf(address(migrator)), 0);
        assertEq(usdc.allowance(address(migrator), address(v2)), 0);
        assertFalse(handler.leftResidue());
    }

    function invariant_noUserTakesAnother() public view {
        assertFalse(handler.tookOther());
        uint256 sum;
        for (uint256 i = 0; i < 4; i++) {
            address user = handler.users(i);
            assertEq(v2.balanceOf(user), handler.mintedFor(user));
            sum += v2.balanceOf(user);
        }
        assertEq(sum, handler.totalMinted());
    }

    /// @dev v2 is seeded 1:1 and never reports yield, so minted shares equal assets paid.
    function invariant_v2SharesMatchRedeemedAssets() public view {
        assertEq(handler.totalMinted(), handler.totalRedeemed());
        uint256 assetSum;
        for (uint256 i = 0; i < 4; i++) {
            address user = handler.users(i);
            assetSum += v2.convertToAssets(v2.balanceOf(user));
        }
        assertEq(assetSum, handler.totalRedeemed());
    }
}
