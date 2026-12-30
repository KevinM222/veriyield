// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";

/// @notice v2 system deployed on a fork of the pinned Base Sepolia block.
/// The live vault is unchanged. These contracts are created in the test.
contract TestnetV2ForkTest is Test, TestnetDeployer {
    uint256 internal constant FORK_BLOCK = 66_747_767;

    TestnetDeployment internal d;
    TestnetVault internal vault;
    TestnetDirectAaveStrategy internal strategy;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        uint256 seed = TestnetConstants.SEED;
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), seed));
        require(ok, "seed mint");

        d = _deploy(
            address(this),
            makeAddr("v2-owner"),
            makeAddr("v2-guardian"),
            makeAddr("v2-allocator"),
            seed,
            makeAddr("v2-proposer2")
        );
        vault = TestnetVault(d.vault);
        strategy = TestnetDirectAaveStrategy(d.strategy);
        assertEq(vault.decimals(), 6);
        assertGt(vault.maxDeposit(address(1)), 0);
        assertEq(strategy.emergencyAdmin(), d.guardianModule);
        assertFalse(strategy.isShutdown());
        assertTrue(d.proposer2 != d.deployer && d.proposer2 != d.ownerSafe);
    }

    function test_depositWithdrawAndRedeemKeepTheDashboardSurface() public {
        address user = makeAddr("v2-user");
        uint256 amount = 1_000e6;
        _mint(user, amount);

        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(vault), amount);
        vm.expectEmit(true, true, false, true, address(vault));
        emit TestnetVault.Deposit(user, user, amount, amount);
        uint256 shares = vault.deposit(amount, user);
        vm.stopPrank();

        assertEq(shares, amount);
        assertEq(vault.balanceOf(user), amount);
        assertEq(vault.decimals(), 6);
        assertEq(vault.maxRedeem(user), amount);
        assertEq(vault.maxWithdraw(user), vault.convertToAssets(amount));
        assertEq(vault.pricePerShare(), vault.totalAssets() * 1e6 / vault.totalSupply());
        assertGt(vault.maxDeposit(user), 0);

        vm.expectEmit(true, true, true, true, address(vault));
        emit TestnetVault.Withdraw(user, user, user, 100e6, 100e6);
        vm.prank(user);
        vault.withdraw(100e6, user, user, 0);

        uint256 rest = vault.maxRedeem(user);
        uint256 quote = vault.convertToAssets(rest);
        vm.prank(user);
        uint256 paid = vault.redeem(rest, user, user, BaseConstants.MAX_LOSS_BPS);
        assertLe(paid, quote);
        assertEq(vault.balanceOf(user), 0);
        assertEq(vault.maxRedeem(user), 0);
    }

    function test_reportEmitsTheBookedDelta() public {
        address user = makeAddr("v2-user");
        _mint(user, 1_000e6);
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(vault), 1_000e6);
        vault.deposit(1_000e6, user);
        vm.stopPrank();

        vm.prank(d.allocator);
        AllocatorGuard(d.allocatorGuard).setTargetDebt(d.strategy, 200e6, BaseConstants.MAX_LOSS_BPS);

        uint256 booked = vault.strategies(d.strategy).current_debt;
        uint256 live = strategy.estimatedAssets();
        (uint256 profit, uint256 loss) = strategy.report();
        if (live >= booked) {
            assertEq(profit, live - booked);
            assertEq(loss, 0);
        } else {
            assertEq(loss, booked - live);
            assertEq(profit, 0);
        }
        assertTrue(profit < booked);

        vm.expectEmit(false, false, false, true, address(vault));
        emit TestnetVault.Reported(profit, loss);
        vm.expectEmit(true, false, false, true, address(d.reporter));
        emit Reporter.Reported(d.strategy, profit, loss, address(this));
        Reporter(d.reporter).reportStrategy(d.strategy);
        assertEq(vault.totalDebt(), strategy.estimatedAssets());
    }

    function test_guardianCanShutDownAndPullAaveFunds() public {
        address user = makeAddr("v2-user");
        _mint(user, 500e6);
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(vault), 500e6);
        vault.deposit(500e6, user);
        vm.stopPrank();
        vm.prank(d.allocator);
        AllocatorGuard(d.allocatorGuard).setTargetDebt(d.strategy, 50e6, BaseConstants.MAX_LOSS_BPS);
        assertGt(IERC20(TestnetConstants.AUSDC).balanceOf(d.strategy), 0);

        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(TestnetDirectAaveStrategy.NotEmergencyAdmin.selector);
        strategy.shutdownStrategy();
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        GuardianModule(d.guardianModule).shutdownStrategy(d.strategy);

        vm.prank(d.guardian);
        GuardianModule(d.guardianModule).shutdownStrategy(d.strategy);
        assertTrue(strategy.isShutdown());

        uint256 debt = vault.strategies(d.strategy).current_debt;
        vm.warp(vm.getBlockTimestamp() + 1 hours + 1);
        vm.prank(d.allocator);
        vm.expectRevert(TestnetDirectAaveStrategy.StrategyShutdown.selector);
        AllocatorGuard(d.allocatorGuard).setTargetDebt(d.strategy, debt + 1e6, BaseConstants.MAX_LOSS_BPS);

        uint256 aBefore = IERC20(TestnetConstants.AUSDC).balanceOf(d.strategy);
        vm.prank(d.guardian);
        GuardianModule(d.guardianModule).emergencyWithdraw(d.strategy, aBefore);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(d.strategy), 0);
        assertGt(IERC20(TestnetConstants.USDC).balanceOf(d.strategy), 0);

        uint256 shares = vault.maxRedeem(user);
        uint256 quote = vault.convertToAssets(shares);
        vm.prank(user);
        uint256 paid = vault.redeem(shares, user, user, BaseConstants.MAX_LOSS_BPS);
        assertGt(paid, 0);
        assertLe(paid, quote);
        assertEq(vault.balanceOf(user), 0);
    }

    function test_constructorsRevertOnMainnet() public {
        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.expectRevert(TestnetVault.Closed.selector);
            new TestnetVault(TestnetConstants.USDC, address(this), FACTORY_MARKER);
        }
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(
            address(this), TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC, address(1)
        );
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}
