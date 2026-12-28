// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {IFiatToken} from "../src/interfaces/IFiatToken.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";

contract Handler is Test {
    VeriYieldLaunch public immutable launch;
    address public immutable alice;
    IYearnVault internal vault;
    IERC20 internal usdc;
    address internal strategy;
    address internal guard;
    address internal reporterAddr;
    address internal hook;
    address internal gm;
    address internal allocator;
    address internal ownerSafe;

    uint256 public pps;
    bool public ppsDroppedWithoutLoss;
    bool public roundTripGain;
    bool public twoKeyLatched;
    bool public idleFloorBroken;
    bool public debtCapBroken;
    bool public reported;
    uint256 public calls;

    constructor(VeriYieldLaunch launch_, address alice_) {
        launch = launch_;
        alice = alice_;
        vault = IYearnVault(launch_.vault());
        usdc = IERC20(BaseConstants.USDC);
        strategy = launch_.strategy();
        guard = launch_.allocatorGuard();
        reporterAddr = launch_.reporter();
        hook = launch_.hook();
        gm = launch_.guardianModule();
        allocator = launch_.allocator();
        ownerSafe = launch_.ownerSafe();
        pps = vault.pricePerShare();
    }

    function deposit(uint256 amount) external {
        amount = bound(amount, 1e6, 2_000e6);
        _oracle();
        _mint(alice, amount);
        vm.startPrank(alice);
        usdc.approve(address(vault), amount);
        try vault.deposit(amount, alice) {} catch {}
        vm.stopPrank();
        _after(false);
    }

    function withdraw(uint256 amount) external {
        uint256 balance = vault.balanceOf(alice);
        if (balance == 0) return;
        uint256 maxOut = vault.maxWithdraw(alice);
        if (maxOut == 0) return;
        amount = bound(amount, 1, maxOut);
        vm.prank(alice);
        try vault.withdraw(amount, alice, alice, 5) {} catch {}
        _after(false);
    }

    function roundTrip(uint256 amount) external {
        amount = bound(amount, 1e6, 500e6);
        _oracle();
        uint256 before = usdc.balanceOf(alice);
        _mint(alice, amount);
        vm.startPrank(alice);
        usdc.approve(address(vault), amount);
        try vault.deposit(amount, alice) returns (uint256 shares) {
            try vault.redeem(shares, alice, alice, 10_000) returns (uint256 assetsOut) {
                if (assetsOut > amount) roundTripGain = true;
            } catch {}
        } catch {}
        vm.stopPrank();
        if (usdc.balanceOf(alice) > before + amount) roundTripGain = true;
        _after(false);
    }

    function allocate(uint256 target) external {
        uint256 assets = vault.totalAssets();
        if (assets == 0) return;
        uint256 budget = (assets * BaseConstants.EPOCH_MOVE_BPS) / 10_000;
        if (budget == 0) return;
        target = bound(target, 0, budget);
        uint256 before = vault.strategies(strategy).current_debt;
        vm.prank(allocator);
        try AllocatorGuard(guard).setTargetDebt(strategy, target, 10) {
            uint256 idle = vault.totalIdle();
            if (idle * 10_000 < vault.totalAssets() * BaseConstants.MIN_IDLE_BPS) idleFloorBroken = true;
            uint256 debt = vault.strategies(strategy).current_debt;
            uint256 capBps = (vault.totalAssets() * BaseConstants.AAVE_CAP_BPS) / 10_000;
            if (debt > BaseConstants.AAVE_CAP_ABS || debt > capBps) debtCapBroken = true;
            before;
        } catch {}
        _after(false);
    }

    function report(uint256) external {
        uint256 nowTs = block.timestamp;
        if (nowTs < Reporter(reporterAddr).lastReport(strategy) + 12 hours) {
            vm.warp(nowTs + 12 hours);
        }
        _oracle();
        try Reporter(reporterAddr).reportStrategy(strategy) {
            reported = true;
        } catch {}
        _after(true);
    }

    function lowerCap(uint256 newCap) external {
        uint256 cap = OracleDepositHook(hook).cap();
        newCap = bound(newCap, 0, cap);
        vm.prank(launch.guardian());
        try GuardianModule(gm).lowerCap(newCap) {} catch {}
        _after(false);
    }

    function enableTwoKey() external {
        if (GuardianModule(gm).twoKeyShutdown()) {
            twoKeyLatched = true;
            return;
        }
        vm.prank(ownerSafe);
        try GuardianModule(gm).enableTwoKeyShutdown() {
            twoKeyLatched = true;
        } catch {}
        _after(false);
    }

    function _after(bool lossOk) internal {
        uint256 next = vault.pricePerShare();
        if (pps != 0 && next + 1 < pps && !lossOk && !reported) ppsDroppedWithoutLoss = true;
        pps = next;
        calls += 1;
        if (GuardianModule(gm).twoKeyShutdown()) twoKeyLatched = true;
    }

    function _oracle() internal {
        uint256 nowTs = block.timestamp;
        vm.mockCall(
            BaseConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), nowTs, nowTs, uint80(1))
        );
        vm.mockCall(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(0), nowTs - 2 hours, nowTs, uint80(1))
        );
    }

    function _mint(address to, uint256 amount) internal {
        IFiatToken token = IFiatToken(BaseConstants.USDC);
        address minter = token.masterMinter();
        vm.startPrank(minter);
        token.configureMinter(minter, type(uint256).max);
        token.mint(to, amount);
        vm.stopPrank();
    }
}

contract InvariantTest is SystemTest {
    Handler internal handler;

    function setUp() public override {
        super.setUp();
        pretendSafeOwner();
        unpause();
        handler = new Handler(launch, alice);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.withdraw.selector;
        selectors[2] = handler.roundTrip.selector;
        selectors[3] = handler.allocate.selector;
        selectors[4] = handler.report.selector;
        selectors[5] = handler.lowerCap.selector;
        selectors[6] = handler.enableTwoKey.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @dev Yearn `maxRedeem` is `min(convertToShares(maxWithdraw), balance)`.
    /// `convertToShares` rounds down, so a 1-asset `maxWithdraw` can be 0 shares
    /// and `maxRedeem` is 0 while that share is still withdrawable.
    function invariant_I1_idleIsRedeemable() public view {
        uint256 shares = vault().balanceOf(alice);
        if (shares == 0 || vault().isPaused()) return;
        uint256 assets = vault().convertToAssets(shares);
        if (assets == 0) return;
        if (vault().totalIdle() < assets) return;
        uint256 maxAssets = vault().maxWithdraw(alice);
        assertGt(maxAssets, 0);
        // convertToShares rounds down, so a 1-asset maxWithdraw is 0 shares.
        if (vault().convertToShares(maxAssets) != 0) assertGt(vault().maxRedeem(alice), 0);
    }

    /// @dev Fork regression for the I1 counterexample: alice holds 1 share,
    /// convertToAssets(1) is 1, idle covers it, and Yearn's rounded maxRedeem is 0.
    function test_I1_oneShareDustIsWithdrawable() public {
        _freshOracle();
        uint256 amount = 100e6;
        uint256 minted = deposit(alice, amount);
        assertEq(minted, amount);

        vm.prank(alice);
        vault().redeem(minted - 1, alice, alice, 10_000);
        assertEq(vault().balanceOf(alice), 1);

        // One airdropped unit, booked by the reporter and then fully unlocked,
        // pushes total assets one unit above the share supply.
        mintUsdc(vaultAddr, 1);
        Reporter(reporterAddr).reportVaultIdle();
        vm.warp(block.timestamp + vault().profitMaxUnlockTime());

        assertEq(vault().balanceOf(alice), 1);
        assertEq(vault().convertToAssets(1), 1);
        assertGe(vault().totalIdle(), vault().convertToAssets(1));
        uint256 maxAssets = vault().maxWithdraw(alice);
        assertGt(maxAssets, 0);
        assertEq(vault().convertToShares(maxAssets), 0);
        assertEq(vault().maxRedeem(alice), 0);

        invariant_I1_idleIsRedeemable();

        vm.prank(alice);
        uint256 burned = vault().withdraw(maxAssets, alice, alice, 0);
        assertEq(burned, 1);
        assertEq(vault().balanceOf(alice), 0);
    }

    function _freshOracle() internal {
        uint256 nowTs = block.timestamp;
        vm.mockCall(
            BaseConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), nowTs, nowTs, uint80(1))
        );
        vm.mockCall(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(0), nowTs - 2 hours, nowTs, uint80(1))
        );
    }

    function invariant_I2_feesStayAtLaunch() public view {
        assertEq(IStrategyControl(launch.strategy()).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertLe(IStrategyControl(launch.strategy()).performanceFee(), BaseConstants.MAX_PERFORMANCE_FEE_BPS);
        assertEq(IStrategyControl(launch.strategy()).performanceFeeRecipient(), launch.ownerSafe());
        assertEq(vault().accountant(), address(0));
    }

    function invariant_I3_hooksAndForbiddenBits() public view {
        assertEq(vault().withdraw_hook(), address(0));
        assertEq(vault().accountant(), address(0));
        assertEq(vault().roles(alice) & VaultRoles.FORBIDDEN, 0);
        assertEq(vault().roles(owner) & VaultRoles.FORBIDDEN, 0);
        assertEq(vault().roles(launch.timelock72()) & VaultRoles.FORBIDDEN, 0);
        assertEq(vault().roles(launch.guardianModule()) & VaultRoles.EMERGENCY_MANAGER, VaultRoles.EMERGENCY_MANAGER);
        assertEq(vault().roles(alice) & VaultRoles.EMERGENCY_MANAGER, 0);
        assertEq(vault().roles(owner) & VaultRoles.EMERGENCY_MANAGER, 0);
    }

    function invariant_I4_allocationCaps() public view {
        assertFalse(handler.debtCapBroken());
    }

    function invariant_I5_modulesHoldNoUsdc() public view {
        IERC20 usdc = IERC20(BaseConstants.USDC);
        assertEq(usdc.balanceOf(launch.roleManager()), 0);
        assertEq(usdc.balanceOf(launch.strategyLock()), 0);
        assertEq(usdc.balanceOf(launch.guardianModule()), 0);
        assertEq(usdc.balanceOf(launch.allocatorGuard()), 0);
        assertEq(usdc.balanceOf(launch.hook()), 0);
        assertEq(usdc.balanceOf(launch.reporter()), 0);
        assertEq(usdc.balanceOf(launch.timelock48()), 0);
        assertEq(usdc.balanceOf(launch.timelock72()), 0);
        assertEq(vault().totalAssets(), vault().totalIdle() + vault().totalDebt());
    }

    function invariant_I6_ppsDropsOnlyOnLoss() public view {
        assertFalse(handler.ppsDroppedWithoutLoss());
    }

    function invariant_I7_hookGatesDepositsOnly() public view {
        if (vault().isPaused()) return;
        if (vault().deposit_hook() == launch.hook()) {
            assertEq(vault().maxDeposit(alice), OracleDepositHook(launch.hook()).available_deposit_limit(alice));
        }
        uint256 shares = vault().balanceOf(alice);
        if (shares == 0) return;
        uint256 assets = vault().convertToAssets(shares);
        if (assets > 0 && vault().totalIdle() >= assets) assertGt(vault().maxWithdraw(alice), 0);
    }

    function invariant_I8_noRoundTripProfit() public view {
        assertFalse(handler.roundTripGain());
    }

    function invariant_I9_strategyRoles() public view {
        IStrategyControl strategy = IStrategyControl(launch.strategy());
        assertEq(strategy.management(), launch.strategyLock());
        assertEq(strategy.pendingManagement(), address(0));
        assertEq(strategy.keeper(), launch.reporter());
        assertEq(strategy.emergencyAdmin(), launch.guardianModule());
    }

    function invariant_I10_queueCannotBeForced() public view {
        assertTrue(vault().use_default_queue());
        assertEq(vault().roles(launch.timelock72()) & VaultRoles.QUEUE_MANAGER, 0);
        assertEq(vault().roles(launch.timelock48()) & VaultRoles.QUEUE_MANAGER, 0);
        assertEq(vault().roles(launch.guardianModule()) & VaultRoles.QUEUE_MANAGER, 0);
        assertEq(vault().roles(alice) & VaultRoles.QUEUE_MANAGER, 0);
        address[] memory queue = vault().get_default_queue();
        for (uint256 i = 0; i < queue.length; ++i) {
            assertEq(queue[i], launch.strategy());
        }
    }

    function invariant_I11_twoKeyIsOneWay() public view {
        GuardianModule gm = GuardianModule(launch.guardianModule());
        if (handler.twoKeyLatched()) assertTrue(gm.twoKeyShutdown());
        if (gm.twoKeyShutdown() && vault().isShutdown() && gm.shutdownAt() >= gm.twoKeyEnabledAt()) {
            assertTrue(gm.shutdownConfirmed());
            assertGt(gm.confirmedExpiry(), 0);
            assertLe(gm.confirmedAt(), gm.confirmedExpiry());
        }
    }

    function invariant_I12_idleFloorAfterAllocator() public view {
        assertFalse(handler.idleFloorBroken());
    }
}
