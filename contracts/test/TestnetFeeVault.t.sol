// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetFeeFactory} from "../src/testnet/TestnetFeeFactory.sol";
import {TestnetFeeStrategy} from "../src/testnet/TestnetFeeStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TokenizedStrategy} from "@tokenized-strategy/TokenizedStrategy.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {GuardianModule} from "../src/GuardianModule.sol";

interface IFeeShares {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Fee shares minted to the Safe must not break TestnetVault accounting.
contract TestnetFeeVaultTest is Test {
    function test_feeSharesDoNotBreakVaultAccounting() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        address actor = makeAddr("actor");
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool minted,) =
            TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", actor, 1_000e6));
        assertTrue(minted);

        vm.startPrank(actor);
        TestnetVault vault = new TestnetVault(TestnetConstants.USDC, actor, address(0xFACADE));
        TestnetFeeFactory factory = new TestnetFeeFactory();
        TokenizedStrategy impl = new TokenizedStrategy(address(factory));
        ThresholdSafe safe = new ThresholdSafe(2);
        TestnetFeeStrategy strategy = new TestnetFeeStrategy(address(impl), address(vault), actor);
        IStrategyControl(address(strategy)).setPerformanceFee(BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        IStrategyControl(address(strategy)).setPerformanceFeeRecipient(address(safe));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), 1_000e6);

        vm.startPrank(actor);
        IERC20(TestnetConstants.USDC).approve(address(vault), 200e6);
        vault.deposit(200e6, actor);
        vault.update_debt(address(strategy), 150e6, 0);
        vm.stopPrank();

        uint256 vaultAssetsBefore = vault.totalAssets();
        uint256 live = strategy.estimatedAssets();
        assertGt(live, 0);

        vm.prank(TestnetConstants.USDC_OWNER);
        TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(strategy), 10e6));

        vm.prank(actor);
        strategy.report();
        uint256 feeShares = IFeeShares(address(strategy)).balanceOf(address(safe));
        assertGt(feeShares, 0);

        vm.prank(actor);
        vault.process_report(address(strategy));
        assertGe(vault.totalAssets() + 2, vaultAssetsBefore);
        assertEq(strategy.estimatedAssets() >= vault.strategies(address(strategy)).current_debt - 2, true);

        uint256 shares = vault.balanceOf(actor);
        vm.prank(actor);
        vault.redeem(shares, actor, actor, 100);
        assertEq(vault.balanceOf(actor), 0);
        assertGt(IFeeShares(address(strategy)).balanceOf(address(safe)), 0);
    }

    function test_strangerCannotDepositOrWithdraw() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        address vault = makeAddr("vault");
        TestnetFeeFactory factory = new TestnetFeeFactory();
        TokenizedStrategy impl = new TokenizedStrategy(address(factory));
        TestnetFeeStrategy strategy = new TestnetFeeStrategy(address(impl), vault, address(this));
        vm.expectRevert(TestnetFeeStrategy.OnlyVault.selector);
        strategy.deposit(1, address(this));
        vm.expectRevert(TestnetFeeStrategy.OnlyVault.selector);
        strategy.withdraw(1, address(this), address(this));
    }

    function test_constructorRevertsMainnetBlockedOnEveryMainnet() public {
        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.expectRevert(TestnetFeeStrategy.MainnetBlocked.selector);
            new TestnetFeeStrategy(address(1), address(2), address(3));
        }
        assertTrue(ChainConfig.isMainnet(1));
    }

    function test_managementFollowsAcceptManagement() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        address actor = makeAddr("actor");
        TestnetVault vault = new TestnetVault(TestnetConstants.USDC, actor, address(0xFACADE));
        TestnetFeeFactory factory = new TestnetFeeFactory();
        TokenizedStrategy impl = new TokenizedStrategy(address(factory));
        TestnetFeeStrategy strategy = new TestnetFeeStrategy(address(impl), address(vault), actor);
        assertEq(strategy.management(), actor);

        GuardianModule module = new GuardianModule(actor, makeAddr("guardian"), address(vault), actor, actor, actor, true, false);
        StrategyManagerLock lock = new StrategyManagerLock(actor, actor, address(module));
        vm.prank(actor);
        IStrategyControl(address(strategy)).setPendingManagement(address(lock));
        vm.prank(actor);
        lock.commitStrategy(address(strategy));
        vm.prank(actor);
        lock.acceptManagement();
        assertEq(strategy.management(), address(lock));
        assertEq(IStrategyControl(address(strategy)).management(), address(lock));
    }

    function test_strangerCannotCallFourArgWithdrawOrRedeem() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        address vault = makeAddr("vault");
        TestnetFeeFactory factory = new TestnetFeeFactory();
        TokenizedStrategy impl = new TokenizedStrategy(address(factory));
        TestnetFeeStrategy strategy = new TestnetFeeStrategy(address(impl), vault, address(this));

        (bool withdrawOk, bytes memory withdrawErr) = address(strategy).call(
            abi.encodeWithSignature("withdraw(uint256,address,address,uint256)", 1, address(this), address(this), 0)
        );
        assertFalse(withdrawOk);
        assertEq(bytes4(withdrawErr), TestnetFeeStrategy.OnlyVault.selector);

        (bool redeemOk, bytes memory redeemErr) = address(strategy).call(
            abi.encodeWithSignature("redeem(uint256,address,address,uint256)", 1, address(this), address(this), 0)
        );
        assertFalse(redeemOk);
        assertEq(bytes4(redeemErr), TestnetFeeStrategy.OnlyVault.selector);
    }
}
