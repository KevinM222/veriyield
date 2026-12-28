// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AllocatorGuard} from "../../src/AllocatorGuard.sol";
import {BaseConstants} from "../../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../../src/GuardianModule.sol";
import {IStrategyControl} from "../../src/interfaces/IStrategyControl.sol";
import {IYearnVault} from "../../src/interfaces/IYearnVault.sol";
import {OracleDepositHook} from "../../src/OracleDepositHook.sol";
import {Reporter} from "../../src/Reporter.sol";
import {YearnHarness} from "../YearnHarness.sol";

interface IHevm {
    function prank(address) external;
    function warp(uint256) external;
}

/// @notice Assertion harness for Echidna and Medusa.
/// Deploy it on a Base fork so the Yearn factory and TokenizedStrategy
/// implementation have code. Foundry does not execute this constructor.
contract YearnEchidna {
    IHevm internal constant HEVM = IHevm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    address internal constant ALICE = address(0xA11CE);
    address internal constant STRANGER = address(0xBEEF);

    YearnHarness internal h;
    IYearnVault internal vault;
    address internal strategy;
    uint256 internal assetsAtShutdown;
    bool internal shut;

    constructor() {
        require(block.chainid == BaseConstants.CHAIN_ID, "base");
        require(BaseConstants.VAULT_FACTORY.code.length > 0, "factory");
        require(BaseConstants.TOKENIZED_STRATEGY.code.length > 0, "strategy impl");
        h = new YearnHarness(address(0x0A0E), address(0x0A0D), address(0x0A11));
        vault = IYearnVault(h.vault());
        strategy = h.strategy();
        address tl48 = h.timelock48();
        address hook_ = h.hook();
        HEVM.prank(tl48);
        OracleDepositHook(hook_).unpauseDeposits();
    }

    function deposit(uint256 amount) public {
        amount = 1e6 + (amount % 5_000e6);
        h.usdc().mint(ALICE, amount);
        HEVM.prank(ALICE);
        h.usdc().approve(address(vault), amount);
        uint256 supplyBefore = vault.totalSupply();
        HEVM.prank(ALICE);
        try vault.deposit(amount, ALICE) {} catch {}
        if (vault.isShutdown() && vault.totalSupply() > supplyBefore) {
            assert(false);
        }
        _check();
    }

    function withdraw(uint256 amount) public {
        uint256 maxOut = vault.maxWithdraw(ALICE);
        if (maxOut == 0) return;
        amount = 1 + (amount % maxOut);
        HEVM.prank(ALICE);
        try vault.withdraw(amount, ALICE, ALICE, 10_000) {} catch {}
        _check();
    }

    function redeem(uint256 shares) public {
        uint256 balance = vault.balanceOf(ALICE);
        if (balance == 0) return;
        shares = 1 + (shares % balance);
        uint256 worth = vault.convertToAssets(balance);
        HEVM.prank(ALICE);
        try vault.redeem(shares, ALICE, ALICE, 10_000) {} catch {
            if (vault.isShutdown() && worth > 1) assert(false);
        }
        _check();
    }

    function allocate(uint256 target) public {
        uint256 assets = vault.totalAssets();
        if (assets == 0) return;
        target = target % (assets + 1);
        uint256 before = vault.strategies(strategy).current_debt;
        HEVM.prank(STRANGER);
        try AllocatorGuard(h.allocatorGuard()).setTargetDebt(strategy, target, BaseConstants.MAX_LOSS_BPS) {
            assert(false);
        } catch {}
        assert(vault.strategies(strategy).current_debt == before);
        HEVM.prank(h.allocator());
        try AllocatorGuard(h.allocatorGuard()).setTargetDebt(strategy, target, BaseConstants.MAX_LOSS_BPS) {} catch {}
        _check();
    }

    function report() public {
        uint256 nowTs = block.timestamp;
        if (nowTs < Reporter(h.reporter()).lastReport(strategy) + BaseConstants.REPORT_INTERVAL) {
            HEVM.warp(nowTs + BaseConstants.REPORT_INTERVAL);
        }
        try Reporter(h.reporter()).reportStrategy(strategy) {} catch {}
        _check();
    }

    function shutdown() public {
        if (vault.isShutdown()) return;
        HEVM.prank(h.guardian());
        try GuardianModule(h.guardianModule()).shutdownVault() {
            shut = true;
            assetsAtShutdown = vault.totalAssets();
        } catch {}
        _check();
    }

    function _check() internal view {
        assert(vault.totalAssets() == vault.totalIdle() + vault.totalDebt());
        assert(vault.totalAssets() <= OracleDepositHook(h.hook()).cap());
        assert(IStrategyControl(strategy).performanceFee() == BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assert(IStrategyControl(strategy).performanceFee() <= BaseConstants.MAX_PERFORMANCE_FEE_BPS);
        assert(vault.accountant() == address(0));
        uint256 sum = vault.balanceOf(ALICE) + vault.balanceOf(BaseConstants.BURN) + vault.balanceOf(address(vault))
            + vault.balanceOf(strategy) + vault.balanceOf(h.sink());
        assert(sum == vault.totalSupply());
        if (vault.isShutdown()) {
            assert(vault.maxDeposit(ALICE) == 0);
            if (shut) assert(vault.totalAssets() <= assetsAtShutdown + 1);
        }
        assert(IERC20(address(h.usdc())).balanceOf(h.allocatorGuard()) == 0);
    }
}
