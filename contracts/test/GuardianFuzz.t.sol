// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {Reporter} from "../src/Reporter.sol";
import {MockYieldStrategy} from "./mocks/YearnMocks.sol";
import {YearnFork} from "./YearnFork.sol";
import {YearnHarness} from "./YearnHarness.sol";

/// @notice Pause, shutdown, and emergency withdraw mixed with user and allocator calls.
contract GuardianHandler is YearnFork {
    YearnHarness public immutable system;
    IYearnVault public immutable vault;
    address public immutable strategy;

    bool public depositedAfterShutdown;
    bool public redeemBlocked;
    uint256 public assetsAtShutdown;
    bool public shut;

    constructor(YearnHarness system_, address alice_, address bob_) {
        system = system_;
        alice = alice_;
        bob = bob_;
        vault = IYearnVault(system_.vault());
        strategy = system_.strategy();
    }

    function deposit(uint256 amount) external {
        _freshFeeds();
        amount = bound(amount, 1e6, 2_000e6);
        uint256 supplyBefore = vault.totalSupply();
        system.usdc().mint(alice, amount);
        vm.startPrank(alice);
        system.usdc().approve(address(vault), amount);
        try vault.deposit(amount, alice) {} catch {}
        vm.stopPrank();
        if (vault.isShutdown() && vault.totalSupply() > supplyBefore) depositedAfterShutdown = true;
    }

    function withdraw(uint256 amount) external {
        uint256 maxOut = vault.maxWithdraw(alice);
        if (maxOut == 0) return;
        amount = bound(amount, 1, maxOut);
        vm.prank(alice);
        try vault.withdraw(amount, alice, alice, 10_000) {} catch {}
    }

    function redeem(uint256 shares) external {
        uint256 balance = vault.balanceOf(alice);
        if (balance == 0) return;
        shares = bound(shares, 1, balance);
        uint256 worth = vault.convertToAssets(balance);
        vm.prank(alice);
        try vault.redeem(shares, alice, alice, 10_000) {} catch {
            if (vault.isShutdown() && worth > 1) redeemBlocked = true;
        }
    }

    function allocate(uint256 target) external {
        _freshFeeds();
        uint256 assets = vault.totalAssets();
        if (assets == 0) return;
        target = bound(target, 0, assets);
        vm.prank(system.allocator());
        try AllocatorGuard(system.allocatorGuard()).setTargetDebt(strategy, target, BaseConstants.MAX_LOSS_BPS) {}
            catch {}
    }

    function report() external {
        _freshFeeds();
        uint256 nowTs = block.timestamp;
        if (nowTs < Reporter(system.reporter()).lastReport(strategy) + BaseConstants.REPORT_INTERVAL) {
            vm.warp(nowTs + BaseConstants.REPORT_INTERVAL);
            _freshFeeds();
        }
        try Reporter(system.reporter()).reportStrategy(strategy) {} catch {}
    }

    function pause() external {
        vm.prank(system.guardian());
        try GuardianModule(system.guardianModule()).pauseDeposits() {} catch {}
    }

    function unpause() external {
        vm.prank(system.timelock48());
        try OracleDepositHook(system.hook()).unpauseDeposits() {} catch {}
        _freshFeeds();
    }

    function stale() external {
        _stalePrice();
    }

    function shutdownVault() external {
        if (vault.isShutdown()) return;
        vm.prank(system.guardian());
        try GuardianModule(system.guardianModule()).shutdownVault() {
            shut = true;
            assetsAtShutdown = vault.totalAssets();
        } catch {}
    }

    function shutdownStrategy() external {
        vm.prank(system.guardian());
        try GuardianModule(system.guardianModule()).shutdownStrategy(strategy) {} catch {}
    }

    function emergencyWithdraw(uint256 amount) external {
        uint256 idle = IERC20(address(system.usdc())).balanceOf(strategy);
        if (idle == 0) return;
        amount = bound(amount, 1, idle);
        vm.prank(system.guardian());
        try GuardianModule(system.guardianModule()).emergencyWithdraw(strategy, amount) {} catch {}
    }

    function realizeLoss(uint256 amount) external {
        uint256 bal = IERC20(address(system.usdc())).balanceOf(strategy);
        if (bal <= 1) return;
        amount = bound(amount, 1, bal / 2);
        MockYieldStrategy(strategy).realizeLoss(amount);
    }
}

contract GuardianFuzzTest is YearnFork {
    GuardianHandler internal handler;

    function setUp() public {
        _fork();
        handler = new GuardianHandler(harness, alice, bob);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](12);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.withdraw.selector;
        selectors[2] = handler.redeem.selector;
        selectors[3] = handler.allocate.selector;
        selectors[4] = handler.report.selector;
        selectors[5] = handler.pause.selector;
        selectors[6] = handler.unpause.selector;
        selectors[7] = handler.stale.selector;
        selectors[8] = handler.shutdownVault.selector;
        selectors[9] = handler.shutdownStrategy.selector;
        selectors[10] = handler.emergencyWithdraw.selector;
        selectors[11] = handler.realizeLoss.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function test_shutdownStillLetsTheUserRedeem() public {
        handler.deposit(2_000e6);
        handler.allocate(500e6);
        handler.shutdownStrategy();
        handler.emergencyWithdraw(type(uint256).max);
        handler.shutdownVault();
        uint256 shares = IYearnVault(harness.vault()).balanceOf(alice);
        assertGt(shares, 0);
        handler.redeem(shares);
        assertEq(IYearnVault(harness.vault()).balanceOf(alice), 0);
        handler.deposit(1_000e6);
        invariant_nothingDepositsAfterShutdown();
        invariant_redeemNotBlocked();
    }

    function invariant_nothingDepositsAfterShutdown() public view {
        assertFalse(handler.depositedAfterShutdown());
        if (!IYearnVault(harness.vault()).isShutdown()) return;
        assertEq(IYearnVault(harness.vault()).maxDeposit(alice), 0);
        if (handler.shut()) assertLe(IYearnVault(harness.vault()).totalAssets(), handler.assetsAtShutdown() + 1);
    }

    function invariant_redeemNotBlocked() public view {
        assertFalse(handler.redeemBlocked());
        if (!IYearnVault(harness.vault()).isShutdown()) return;
        uint256 shares = IYearnVault(harness.vault()).balanceOf(alice);
        if (shares == 0) return;
        if (IYearnVault(harness.vault()).convertToAssets(shares) > 1) {
            assertGt(IYearnVault(harness.vault()).maxRedeem(alice), 0);
        }
    }
}
