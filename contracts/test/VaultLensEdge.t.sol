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
import {VaultEdgeLens} from "../src/lens/VaultEdgeLens.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {MockAggregator, MockUSDC} from "./mocks/YearnMocks.sol";

/// @dev Books `amount - shortfall` so `totalAssets` falls after an allocate.
contract ShortCreditLender {
    address public immutable vault;
    IERC20 public immutable asset;
    uint256 public held;
    uint256 public shortfall;

    constructor(address vault_, address asset_) {
        vault = vault_;
        asset = IERC20(asset_);
    }

    function setShortfall(uint256 next) external {
        shortfall = next;
    }

    function deposit(uint256 amount, address receiver) external returns (uint256) {
        require(msg.sender == vault && receiver == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), amount);
        uint256 credited = amount > shortfall ? amount - shortfall : 0;
        held += credited;
        return credited;
    }

    function withdraw(uint256 amount, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        if (amount > held) amount = held;
        held -= amount;
        if (amount > 0) asset.transfer(receiver, amount);
        return amount;
    }

    function estimatedAssets() external view returns (uint256) {
        return held;
    }

    function report() external pure returns (uint256, uint256) {
        return (0, 0);
    }

    function lose(uint256 amount) external {
        if (amount > held) amount = held;
        held -= amount;
    }
}

contract DustAsset {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract LossyDustStrategy {
    IERC20 public immutable asset;
    address public immutable vault;
    uint256 public held;

    constructor(address asset_, address vault_) {
        asset = IERC20(asset_);
        vault = vault_;
    }

    function deposit(uint256 assets, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), assets);
        held += assets;
        return assets;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        uint256 pay = assets > held ? held : assets;
        held -= pay;
        if (pay > 0) asset.transfer(receiver, pay);
        return pay;
    }

    function estimatedAssets() external view returns (uint256) {
        return held;
    }

    function lose(uint256 amount) external {
        if (amount > held) amount = held;
        held -= amount;
    }
}

contract OverflowShareVault {
    function totalSupply() external pure returns (uint256) {
        return type(uint256).max;
    }

    function totalAssets() external pure returns (uint256) {
        return type(uint256).max;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 1;
    }
}

contract TotalLossVault {
    function totalSupply() external pure returns (uint256) {
        return 100e6;
    }

    function totalAssets() external pure returns (uint256) {
        return 0;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 100e6;
    }
}

contract TinyBudgetGuard {
    address public immutable VAULT;
    uint256 public epochStart;
    uint256 public movedThisEpoch;
    uint256 public epochMoveBps;

    constructor(address vault_, uint256 moved, uint256 bps) {
        VAULT = vault_;
        epochStart = block.timestamp;
        movedThisEpoch = moved;
        epochMoveBps = bps;
    }
}

contract TinyBudgetVault {
    function totalAssets() external pure returns (uint256) {
        return 12;
    }
}

contract RatioVault {
    uint256 public immutable totalSupply;
    uint256 public immutable totalAssets;

    constructor(uint256 supply_, uint256 assets_) {
        totalSupply = supply_;
        totalAssets = assets_;
    }

    function isShutdown() external pure returns (bool) {
        return false;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 2;
    }
}

/// @notice Differential quotes for V2-4 dust rules and V2-5 epoch headroom.
contract VaultLensEdgeTest is Test {
    address internal constant FACTORY = address(uint160(uint256(keccak256("veriyield.testnet.vault.factory"))));

    MockUSDC internal usdc;
    MockAggregator internal feed;
    TestnetSequencerBypass internal bypass;
    TestnetVault internal vault;
    ShortCreditLender internal strategy;
    OracleDepositHook internal hook;
    GuardianModule internal gm;
    AllocatorGuard internal guard;
    Reporter internal reporter;
    VaultEdgeLens internal lens;

    address internal owner;
    address internal guardian;
    address internal allocator;
    address internal alice;
    address internal bob;

    function setUp() public {
        vm.warp(30 days);
        owner = makeAddr("owner");
        guardian = makeAddr("guardian");
        allocator = makeAddr("allocator");
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        _deploy();
        lens = new VaultEdgeLens();
    }

    function test_edgeLensFitsTheRuntimeLimit() public view {
        assertLt(address(lens).code.length, 24_576);
        assertEq(lens.EPOCH_HEADROOM(), 2);
    }

    function test_quoteMintShutdownAndOverMaxAreReverts() public {
        uint256 room = vault.maxDeposit(bob);
        VaultEdgeLens.MintQuote memory over = lens.quoteMint(address(vault), room + 1);
        assertTrue(over.known);
        assertTrue(over.overMax);
        assertTrue(over.wouldRevert);
        assertEq(over.assets, room + 1);

        vm.prank(guardian);
        gm.shutdownVault();
        VaultEdgeLens.MintQuote memory shut = lens.quoteMint(address(vault), 1e6);
        assertTrue(shut.shutdown);
        assertTrue(shut.wouldRevert);
        assertEq(shut.maxDeposit, 0);

        usdc.mint(bob, 1e6);
        vm.startPrank(bob);
        usdc.approve(address(vault), 1e6);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.mint(1e6, bob);
        vm.stopPrank();
        assertEq(usdc.balanceOf(bob), 1e6);
        assertEq(vault.balanceOf(bob), 0);
    }

    function test_emptyVaultMinDepositIsOne() public {
        TestnetVault fresh = new TestnetVault(address(usdc), address(this), FACTORY);
        assertEq(fresh.totalSupply(), 0);
        assertEq(lens.minDepositForNonZero(address(fresh)), 1);
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(fresh), 1);
        assertTrue(q.known);
        assertFalse(q.wouldRevert);
        assertEq(q.shares, 1);
        assertEq(q.assetsBack, 1);
    }

    function test_minDepositBinarySearchWhenTheMinimumIsNotAPowerOfTwo() public {
        RatioVault ratio = new RatioVault(1, 6);
        uint256 minAssets = lens.minDepositForNonZero(address(ratio));
        assertEq(minAssets, 6);
        VaultEdgeLens.DepositQuote memory five = lens.quoteDeposit(address(ratio), 5);
        assertTrue(five.known);
        assertTrue(five.wouldRevert);
        assertTrue(five.zeroShares);
        VaultEdgeLens.DepositQuote memory six = lens.quoteDeposit(address(ratio), 6);
        assertFalse(six.wouldRevert);
        assertEq(six.shares, 1);
        assertEq(six.assetsBack, 6);
    }

    function test_mintAndRedeemOverflowQuotesRevert() public {
        RatioVault ratio = new RatioVault(2, 2 ** 255);
        VaultEdgeLens.MintQuote memory m = lens.quoteMint(address(ratio), 2);
        assertTrue(m.known);
        assertTrue(m.wouldRevert);
        assertEq(m.shares, 2);
        assertEq(m.assets, 0);

        VaultEdgeLens.RedeemQuote memory r = lens.quoteRedeem(address(ratio), alice, 2);
        assertTrue(r.known);
        assertTrue(r.wouldRevert);
        assertEq(r.ownerShares, 2);
        assertEq(r.assets, 0);
        assertFalse(r.exceedsBalance);
    }

    function test_epochBudgetDiscoveryRejectsAMismatchedRoleManager() public {
        TinyBudgetVault tiny = new TinyBudgetVault();
        VaultEdgeLens.EpochBudgetView memory missing = lens.epochBudget(address(tiny));
        assertFalse(missing.known);
        assertEq(missing.headroom, 2);
        assertEq(missing.budget, 0);

        TinyBudgetGuard overflowGuard = new TinyBudgetGuard(address(vault), 0, 10_001);
        VaultEdgeLens.EpochBudgetView memory badBps = lens.epochBudget(address(vault), address(overflowGuard));
        assertTrue(badBps.known);
        assertFalse(badBps.limitsKnown);
        assertEq(badBps.epochMoveBps, 10_001);
        assertEq(badBps.budget, 0);
        assertEq(badBps.safeRemaining, 0);
    }

    function test_quoteDepositOnAHealthyVaultMintsOneToOne() public {
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(vault), 5e6);
        assertTrue(q.known);
        assertFalse(q.wouldRevert);
        assertEq(q.shares, 5e6);
        assertEq(q.assetsBack, 5e6);
        assertEq(q.maxDeposit, vault.maxDeposit(bob));
        assertEq(lens.minDepositForNonZero(address(vault)), 1);

        usdc.mint(bob, 5e6);
        vm.startPrank(bob);
        usdc.approve(address(vault), 5e6);
        uint256 minted = vault.deposit(5e6, bob);
        vm.stopPrank();
        assertEq(minted, q.shares);
        assertEq(vault.balanceOf(bob), 5e6);
        assertEq(vault.convertToAssets(minted), 5e6);
    }

    function test_quoteMintOnAHealthyVaultPullsTheSameAssets() public {
        VaultEdgeLens.MintQuote memory q = lens.quoteMint(address(vault), 3e6);
        assertTrue(q.known);
        assertFalse(q.wouldRevert);
        assertEq(q.assets, 3e6);
        assertEq(q.assetsBack, 3e6);

        usdc.mint(bob, q.assets);
        vm.startPrank(bob);
        usdc.approve(address(vault), q.assets);
        uint256 pulled = vault.mint(3e6, bob);
        vm.stopPrank();
        assertEq(pulled, q.assets);
        assertEq(vault.balanceOf(bob), 3e6);
    }

    function test_quoteRedeemPaysTheShareValue() public {
        VaultEdgeLens.RedeemQuote memory q = lens.quoteRedeem(address(vault), alice, 10e6);
        assertTrue(q.known);
        assertFalse(q.wouldRevert);
        assertEq(q.ownerShares, 100e6);
        assertEq(q.assets, 10e6);
        assertFalse(q.fullExit);
        assertFalse(q.zeroValue);

        vm.prank(alice);
        uint256 paid = vault.redeem(10e6, alice, alice);
        assertEq(paid, q.assets);
        assertEq(vault.balanceOf(alice), 90e6);
        assertEq(usdc.balanceOf(alice), 10e6);
    }

    function test_zeroDepositAndZeroMintAndZeroRedeemAreQuotedAsReverts() public {
        VaultEdgeLens.DepositQuote memory d = lens.quoteDeposit(address(vault), 0);
        assertTrue(d.known);
        assertTrue(d.wouldRevert);
        assertTrue(d.zeroShares);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(0, alice);

        VaultEdgeLens.MintQuote memory m = lens.quoteMint(address(vault), 0);
        assertTrue(m.wouldRevert);
        assertTrue(m.zeroShares);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.mint(0, alice);

        VaultEdgeLens.RedeemQuote memory r = lens.quoteRedeem(address(vault), alice, 0);
        assertTrue(r.known);
        assertTrue(r.wouldRevert);
        vm.prank(alice);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(0, alice, alice);
        assertEq(vault.balanceOf(alice), 100e6);
    }

    function test_shutdownQuotesADepositRevertAndKeepsTheCash() public {
        vm.prank(guardian);
        gm.shutdownVault();
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(vault), 1e6);
        assertTrue(q.known);
        assertTrue(q.shutdown);
        assertTrue(q.wouldRevert);
        assertEq(q.maxDeposit, 0);

        usdc.mint(bob, 1e6);
        vm.startPrank(bob);
        usdc.approve(address(vault), 1e6);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1e6, bob);
        vm.stopPrank();
        assertEq(usdc.balanceOf(bob), 1e6);
        assertEq(vault.balanceOf(bob), 0);
    }

    function test_overMaxDepositIsQuotedAsARevert() public {
        uint256 room = vault.maxDeposit(bob);
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(vault), room + 1);
        assertTrue(q.overMax);
        assertTrue(q.wouldRevert);

        usdc.mint(bob, room + 1);
        vm.startPrank(bob);
        usdc.approve(address(vault), room + 1);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(room + 1, bob);
        vm.stopPrank();
        assertEq(usdc.balanceOf(bob), room + 1);
    }

    function test_unreadableVaultQuotesAreUnknown() public view {
        VaultEdgeLens.DepositQuote memory d = lens.quoteDeposit(address(0), 1);
        assertFalse(d.known);
        assertFalse(d.wouldRevert);
        assertEq(d.shares, 0);

        VaultEdgeLens.MintQuote memory m = lens.quoteMint(address(1), 1);
        assertFalse(m.known);
        assertEq(m.assets, 0);

        VaultEdgeLens.RedeemQuote memory r = lens.quoteRedeem(address(0), alice, 1);
        assertFalse(r.known);
        assertEq(r.assets, 0);

        assertEq(lens.minDepositForNonZero(address(0)), 0);

        VaultEdgeLens.EpochBudgetView memory e = lens.epochBudget(address(0));
        assertFalse(e.known);
        assertEq(e.budget, 0);
        assertEq(e.headroom, 2);
    }

    function test_overflowingShareMathQuotesARevert() public {
        OverflowShareVault overflow = new OverflowShareVault();
        VaultEdgeLens.DepositQuote memory d = lens.quoteDeposit(address(overflow), 2);
        assertTrue(d.known);
        assertTrue(d.wouldRevert);
        assertEq(d.shares, 0);

        VaultEdgeLens.MintQuote memory m = lens.quoteMint(address(overflow), 2);
        assertTrue(m.known);
        assertTrue(m.wouldRevert);

        VaultEdgeLens.RedeemQuote memory r = lens.quoteRedeem(address(overflow), alice, 2);
        assertTrue(r.known);
        assertTrue(r.wouldRevert);
        assertEq(r.assets, 0);
    }

    function test_totalLossHasNoNonZeroDeposit() public {
        TotalLossVault lost = new TotalLossVault();
        assertEq(lens.minDepositForNonZero(address(lost)), 0);
        VaultEdgeLens.DepositQuote memory d = lens.quoteDeposit(address(lost), 1);
        assertTrue(d.known);
        assertTrue(d.wouldRevert);
        assertTrue(d.zeroValue);

        VaultEdgeLens.RedeemQuote memory full = lens.quoteRedeem(address(lost), alice, 100e6);
        assertTrue(full.known);
        assertTrue(full.zeroValue);
        assertTrue(full.fullExit);
        assertFalse(full.wouldRevert);

        VaultEdgeLens.RedeemQuote memory partialRedeem = lens.quoteRedeem(address(lost), alice, 1);
        assertTrue(partialRedeem.wouldRevert);
        assertTrue(partialRedeem.zeroValue);
        assertFalse(partialRedeem.fullExit);
    }

    function test_epochBudgetMatchesTheGuardAndLeavesTwoUnits() public {
        VaultEdgeLens.EpochBudgetView memory beforeMove = lens.epochBudget(address(vault));
        assertTrue(beforeMove.known);
        assertTrue(beforeMove.limitsKnown);
        assertEq(beforeMove.guard, address(guard));
        assertEq(beforeMove.totalAssets, 100e6);
        assertEq(beforeMove.budget, 25e6);
        assertEq(beforeMove.movedThisEpoch, 0);
        assertEq(beforeMove.remaining, 25e6);
        assertEq(beforeMove.safeRemaining, 25e6 - 2);
        assertEq(beforeMove.headroom, lens.EPOCH_HEADROOM());

        vm.prank(allocator);
        guard.setTargetDebt(address(strategy), 10e6, BaseConstants.MAX_LOSS_BPS);
        VaultEdgeLens.EpochBudgetView memory afterMove = lens.epochBudget(address(vault), address(guard));
        assertEq(afterMove.movedThisEpoch, 10e6);
        assertEq(afterMove.effectiveMoved, 10e6);
        assertEq(afterMove.totalAssets, vault.totalAssets());
        assertEq(afterMove.budget, vault.totalAssets() * BaseConstants.EPOCH_MOVE_BPS / BaseConstants.BPS);
        assertEq(afterMove.remaining, afterMove.budget - 10e6);
        assertEq(afterMove.safeRemaining, afterMove.remaining - 2);
        assertEq(vault.strategies(address(strategy)).current_debt, 10e6);
    }

    function test_epochRollZerosTheEffectiveMovedCounter() public {
        vm.prank(allocator);
        guard.setTargetDebt(address(strategy), 10e6, BaseConstants.MAX_LOSS_BPS);
        uint256 storedStart = guard.epochStart();
        vm.warp(storedStart + 1 days);
        VaultEdgeLens.EpochBudgetView memory e = lens.epochBudget(address(vault));
        assertEq(guard.movedThisEpoch(), 10e6);
        assertEq(e.movedThisEpoch, 10e6);
        assertEq(e.effectiveMoved, 0);
        assertEq(e.remaining, e.budget);
        assertEq(e.safeRemaining, e.budget - 2);
    }

    function test_safeRemainingAbsorbsATwoUnitBookingDrop() public {
        vm.prank(allocator);
        guard.setTargetDebt(address(strategy), 8e6, BaseConstants.MAX_LOSS_BPS);
        uint256 debtAfterFirst = vault.strategies(address(strategy)).current_debt;
        assertEq(debtAfterFirst, 8e6);

        VaultEdgeLens.EpochBudgetView memory quoted = lens.epochBudget(address(vault));
        uint256 staleRemaining = quoted.remaining;
        assertEq(quoted.safeRemaining, staleRemaining - 2);
        assertEq(quoted.movedThisEpoch, 8e6);

        strategy.lose(2);
        reporter.reportStrategy(address(strategy));
        assertEq(vault.totalAssets(), quoted.totalAssets - 2);

        vm.warp(block.timestamp + 1 hours);
        uint256 current = vault.strategies(address(strategy)).current_debt;
        assertEq(current, debtAfterFirst - 2);
        vm.prank(allocator);
        guard.setTargetDebt(address(strategy), current + quoted.safeRemaining, BaseConstants.MAX_LOSS_BPS);
        uint256 debt = vault.strategies(address(strategy)).current_debt;
        assertEq(debt, current + quoted.safeRemaining);
        assertLe(guard.movedThisEpoch(), quoted.movedThisEpoch + quoted.safeRemaining);
        assertGt(guard.movedThisEpoch(), quoted.movedThisEpoch);
    }

    function test_tinyRemainingLeavesSafeRemainingAtZero() public {
        TinyBudgetVault tiny = new TinyBudgetVault();
        TinyBudgetGuard tinyGuard = new TinyBudgetGuard(address(tiny), 2, 2_500);
        VaultEdgeLens.EpochBudgetView memory e = lens.epochBudget(address(tiny), address(tinyGuard));
        assertTrue(e.known);
        assertTrue(e.limitsKnown);
        assertEq(e.budget, 3);
        assertEq(e.remaining, 1);
        assertEq(e.safeRemaining, 0);
        assertEq(e.movedThisEpoch, 2);
    }

    function test_guardBoundToAnotherVaultIsUnknown() public {
        TinyBudgetVault tiny = new TinyBudgetVault();
        TinyBudgetGuard other = new TinyBudgetGuard(address(tiny), 0, 2_500);
        VaultEdgeLens.EpochBudgetView memory e = lens.epochBudget(address(vault), address(other));
        assertFalse(e.known);
        assertEq(e.guard, address(other));
        assertEq(e.budget, 0);
    }

    function testFuzz_quoteDepositMatchesARealDeposit(uint96 raw) public {
        uint256 assets = bound(uint256(raw), 0, vault.maxDeposit(bob) + 3);
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(vault), assets);
        assertTrue(q.known);
        usdc.mint(bob, assets == 0 ? 1 : assets);
        vm.startPrank(bob);
        usdc.approve(address(vault), assets == 0 ? 1 : assets);
        if (q.wouldRevert) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.deposit(assets, bob);
            assertEq(vault.balanceOf(bob), 0);
        } else {
            uint256 minted = vault.deposit(assets, bob);
            assertEq(minted, q.shares);
            assertEq(vault.convertToAssets(minted), q.assetsBack);
            assertEq(vault.balanceOf(bob), minted);
            assertGt(q.assetsBack, 0);
        }
        vm.stopPrank();
    }

    function testFuzz_quoteMintMatchesARealMint(uint96 raw) public {
        uint256 shares = bound(uint256(raw), 0, 20e6);
        VaultEdgeLens.MintQuote memory q = lens.quoteMint(address(vault), shares);
        assertTrue(q.known);
        uint256 fund = q.assets == 0 ? 1 : q.assets;
        usdc.mint(bob, fund);
        vm.startPrank(bob);
        usdc.approve(address(vault), fund);
        if (q.wouldRevert) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.mint(shares, bob);
            assertEq(vault.balanceOf(bob), 0);
        } else {
            uint256 pulled = vault.mint(shares, bob);
            assertEq(pulled, q.assets);
            assertEq(vault.balanceOf(bob), shares);
            assertGt(vault.convertToAssets(shares), 0);
        }
        vm.stopPrank();
    }

    function testFuzz_quoteRedeemMatchesARealRedeem(uint96 raw) public {
        uint256 held = vault.balanceOf(alice);
        uint256 shares = bound(uint256(raw), 0, held + 1);
        VaultEdgeLens.RedeemQuote memory q = lens.quoteRedeem(address(vault), alice, shares);
        assertTrue(q.known);
        assertEq(q.ownerShares, held);
        vm.prank(alice);
        if (q.wouldRevert) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.redeem(shares, alice, alice);
            assertEq(vault.balanceOf(alice), held);
        } else {
            uint256 paid = vault.redeem(shares, alice, alice);
            assertEq(vault.balanceOf(alice), held - shares);
            if (q.zeroValue) assertEq(paid, 0);
            else assertEq(paid, q.assets);
        }
    }

    function testFuzz_safeRemainingNeverTripsTheEpochCap(uint96 raw) public {
        VaultEdgeLens.EpochBudgetView memory e = lens.epochBudget(address(vault));
        assertTrue(e.known);
        uint256 current = 0;
        uint256 idle = vault.totalIdle();
        uint256 floor = vault.totalAssets() * BaseConstants.MIN_IDLE_BPS / BaseConstants.BPS;
        uint256 room = idle > floor ? idle - floor : 0;
        uint256 capRoom = vault.totalAssets() * BaseConstants.AAVE_CAP_BPS / BaseConstants.BPS;
        uint256 maxDelta = e.safeRemaining;
        if (room < maxDelta) maxDelta = room;
        if (capRoom < maxDelta) maxDelta = capRoom;
        if (maxDelta == 0) {
            assertEq(e.safeRemaining, e.remaining > 2 ? e.remaining - 2 : 0);
            return;
        }
        uint256 delta = bound(uint256(raw), 1, maxDelta);
        vm.prank(allocator);
        try guard.setTargetDebt(address(strategy), current + delta, BaseConstants.MAX_LOSS_BPS) {
            assertEq(vault.strategies(address(strategy)).current_debt, delta);
            assertLe(guard.movedThisEpoch(), e.budget);
        } catch (bytes memory err) {
            bytes4 sel;
            assembly {
                sel := mload(add(err, 32))
            }
            assertTrue(sel != AllocatorGuard.EpochMoveExceeded.selector);
        }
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
        strategy = new ShortCreditLender(address(vault), address(usdc));
        reporter = new Reporter(address(vault));
        guard = new AllocatorGuard(address(vault), address(gm), address(tl72), allocator, address(strategy));
        VeriYieldRoleManager roles = new VeriYieldRoleManager(
            address(tl72), address(tl48), address(this), address(gm), address(guard), address(reporter), address(usdc), FACTORY
        );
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
    }
}

/// @notice Dust quotes while price per share is below 1.
contract VaultLensDustQuoteTest is Test {
    VaultEdgeLens internal lens;
    TestnetVault internal vault;
    LossyDustStrategy internal strategy;
    DustAsset internal token;
    address internal holder;
    address internal dust;

    function setUp() public {
        lens = new VaultEdgeLens();
        token = new DustAsset();
        vault = new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("dust-lens")))));
        strategy = new LossyDustStrategy(address(token), address(vault));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), type(uint256).max);
        holder = address(this);
        token.mint(holder, 10_000_000);
        token.approve(address(vault), 10_000_000);
        vault.deposit(10_000_000, holder);
        vault.update_debt(address(strategy), 1_000_000, 0);
        strategy.lose(2);
        vault.process_report(address(strategy));
        vault.update_debt(address(strategy), 0, 0);
        assertLt(vault.pricePerShare(), 1e6);
        assertEq(vault.convertToAssets(1), 0);
        dust = makeAddr("dust-holder");
        vault.transfer(dust, 1);
    }

    function test_oneUnitDepositAndMintAreQuotedAsReverts() public {
        VaultEdgeLens.DepositQuote memory d = lens.quoteDeposit(address(vault), 1);
        assertTrue(d.known);
        assertTrue(d.wouldRevert);
        assertTrue(d.zeroValue);
        assertEq(d.shares, vault.convertToShares(1));
        assertEq(d.assetsBack, 0);
        assertGt(vault.maxDeposit(holder), 1);

        token.mint(holder, 1);
        token.approve(address(vault), 1);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1, holder);
        assertEq(token.balanceOf(holder), 1);

        VaultEdgeLens.MintQuote memory m = lens.quoteMint(address(vault), 1);
        assertTrue(m.wouldRevert);
        assertTrue(m.zeroValue);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.mint(1, holder);
    }

    function test_minDepositMintsSharesWorthAtLeastOne() public {
        uint256 minAssets = lens.minDepositForNonZero(address(vault));
        assertGt(minAssets, 1);
        VaultEdgeLens.DepositQuote memory below = lens.quoteDeposit(address(vault), minAssets - 1);
        assertTrue(below.wouldRevert);
        assertTrue(below.zeroValue);

        VaultEdgeLens.DepositQuote memory atMin = lens.quoteDeposit(address(vault), minAssets);
        assertFalse(atMin.wouldRevert);
        assertGe(atMin.assetsBack, 1);
        assertEq(vault.convertToAssets(vault.convertToShares(minAssets)), atMin.assetsBack);

        token.mint(holder, minAssets);
        token.approve(address(vault), minAssets);
        uint256 minted = vault.deposit(minAssets, holder);
        assertEq(minted, atMin.shares);
        assertGe(vault.convertToAssets(minted), 1);
    }

    function test_partialZeroRedeemRevertsAndFullDustExitDoesNot() public {
        VaultEdgeLens.RedeemQuote memory partialRedeem = lens.quoteRedeem(address(vault), holder, 1);
        assertTrue(partialRedeem.known);
        assertTrue(partialRedeem.zeroValue);
        assertFalse(partialRedeem.fullExit);
        assertTrue(partialRedeem.wouldRevert);
        uint256 beforeShares = vault.balanceOf(holder);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(1, holder, holder);
        assertEq(vault.balanceOf(holder), beforeShares);

        VaultEdgeLens.RedeemQuote memory full = lens.quoteRedeem(address(vault), dust, 1);
        assertTrue(full.zeroValue);
        assertTrue(full.fullExit);
        assertFalse(full.wouldRevert);
        vm.prank(dust);
        uint256 paid = vault.redeem(1, dust, dust);
        assertEq(paid, 0);
        assertEq(vault.balanceOf(dust), 0);
    }

    function test_redeemAboveTheOwnerBalanceIsQuotedAsARevert() public {
        uint256 held = vault.balanceOf(dust);
        VaultEdgeLens.RedeemQuote memory q = lens.quoteRedeem(address(vault), dust, held + 1);
        assertTrue(q.exceedsBalance);
        assertTrue(q.wouldRevert);
        vm.prank(dust);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(held + 1, dust, dust);
        assertEq(vault.balanceOf(dust), held);
    }

    function testFuzz_dustDepositQuoteMatchesTheVault(uint96 raw) public {
        uint256 minAssets = lens.minDepositForNonZero(address(vault));
        uint256 assets = bound(uint256(raw), 0, minAssets + 8);
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(vault), assets);
        assertTrue(q.known);
        token.mint(holder, assets == 0 ? 1 : assets);
        token.approve(address(vault), assets == 0 ? 1 : assets);
        uint256 sharesBefore = vault.balanceOf(holder);
        if (q.wouldRevert) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.deposit(assets, holder);
            assertEq(vault.balanceOf(holder), sharesBefore);
        } else {
            uint256 minted = vault.deposit(assets, holder);
            assertEq(minted, q.shares);
            assertGe(vault.convertToAssets(minted), 1);
            assertEq(vault.balanceOf(holder), sharesBefore + minted);
        }
    }

    function testFuzz_dustMintQuoteMatchesTheVault(uint96 raw) public {
        uint256 shares = bound(uint256(raw), 0, 8);
        VaultEdgeLens.MintQuote memory q = lens.quoteMint(address(vault), shares);
        assertTrue(q.known);
        uint256 fund = q.assets == 0 ? 1 : q.assets;
        token.mint(holder, fund);
        token.approve(address(vault), fund);
        uint256 beforeShares = vault.balanceOf(holder);
        if (q.wouldRevert) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.mint(shares, holder);
            assertEq(vault.balanceOf(holder), beforeShares);
        } else {
            uint256 pulled = vault.mint(shares, holder);
            assertEq(pulled, q.assets);
            assertEq(vault.balanceOf(holder), beforeShares + shares);
            assertGt(vault.convertToAssets(shares), 0);
        }
    }

    function testFuzz_dustRedeemQuoteMatchesTheVault(uint96 raw) public {
        uint256 held = vault.balanceOf(holder);
        uint256 shares = bound(uint256(raw), 0, held);
        VaultEdgeLens.RedeemQuote memory q = lens.quoteRedeem(address(vault), holder, shares);
        assertTrue(q.known);
        if (q.wouldRevert) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.redeem(shares, holder, holder);
            assertEq(vault.balanceOf(holder), held);
        } else {
            uint256 paid = vault.redeem(shares, holder, holder);
            assertEq(vault.balanceOf(holder), held - shares);
            assertEq(paid, q.assets);
        }
    }

    function testFuzz_minDepositIsTheFirstNonZeroRoundTrip(uint96 raw) public view {
        uint256 minAssets = lens.minDepositForNonZero(address(vault));
        assertGt(minAssets, 1);
        uint256 probe = bound(uint256(raw), 1, minAssets + 5);
        uint256 mintedShares = vault.convertToShares(probe);
        bool value = mintedShares > 0 && vault.convertToAssets(mintedShares) > 0;
        if (probe < minAssets) assertFalse(value);
        else assertTrue(value);
        VaultEdgeLens.DepositQuote memory q = lens.quoteDeposit(address(vault), probe);
        assertEq(q.wouldRevert, !value);
    }
}
