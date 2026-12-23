// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @dev First Base Sepolia block where the live v2 vault is shut.
/// Allocation landed at 72,539,495: 15 USDC supplied, aUSDC credited 14,999,999.
uint256 constant V2_SHUTDOWN_FORK_BLOCK = 72_539_597;

/// @notice Read-only investigation of the shut v2 vault. No contract change.
/// The last user holder can exit in full. Booked assets stay 1 unit above
/// idle plus strategy recoverable assets because Aave credited 1 unit less
/// than the vault booked as debt.
contract V2ShutdownLiquidityForkTest is Test {
    address internal constant VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;
    address internal constant STRATEGY = 0xF601913951B09889067BaDC2ebD582ec9366db46;
    address internal constant HOLDER = 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5;
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    function setUp() public {
        vm.createSelectFork(
            vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), V2_SHUTDOWN_FORK_BLOCK
        );
    }

    function test_shutdownBooksOneUnitMoreThanAaveReturned() public view {
        TestnetVault vault = TestnetVault(VAULT);
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(STRATEGY);
        assertTrue(vault.isShutdown());
        assertEq(vault.totalIdle(), 45e6);
        assertEq(vault.totalDebt(), 15e6);
        assertEq(vault.totalAssets(), 60e6);
        assertEq(vault.totalSupply(), 60e6);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(VAULT), 45e6);
        assertEq(strategy.estimatedAssets(), 14_999_999);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(STRATEGY), 14_999_999);
        assertEq(vault.totalIdle() + strategy.estimatedAssets(), 59_999_999);
        assertEq(vault.balanceOf(HOLDER), 50e6);
        assertEq(vault.balanceOf(DEAD), 10e6);
        assertEq(vault.maxWithdraw(HOLDER), 50e6);
    }

    function test_lastUserHolderWithdrawsInFullAtZeroBps() public {
        TestnetVault vault = TestnetVault(VAULT);
        IERC20 usdc = IERC20(TestnetConstants.USDC);
        uint256 before = usdc.balanceOf(HOLDER);
        uint256 maxW = vault.maxWithdraw(HOLDER);
        vm.prank(HOLDER);
        uint256 burned = vault.withdraw(maxW, HOLDER, HOLDER, 0);
        assertEq(burned, 50e6);
        assertEq(usdc.balanceOf(HOLDER) - before, 50e6);
        assertEq(vault.balanceOf(HOLDER), 0);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalDebt(), 10e6);
        assertEq(TestnetDirectAaveStrategy(STRATEGY).estimatedAssets(), 9_999_998);
        assertEq(vault.balanceOf(DEAD), 10e6);
        assertEq(vault.convertToAssets(vault.balanceOf(DEAD)), 10e6);
    }

    function test_lastUserHolderRedeemPaysInFull() public {
        TestnetVault vault = TestnetVault(VAULT);
        IERC20 usdc = IERC20(TestnetConstants.USDC);
        uint256 before = usdc.balanceOf(HOLDER);
        uint256 shares = vault.balanceOf(HOLDER);
        vm.prank(HOLDER);
        uint256 paid = vault.redeem(shares, HOLDER, HOLDER);
        assertEq(paid, 50e6);
        assertEq(usdc.balanceOf(HOLDER) - before, 50e6);
        assertEq(vault.balanceOf(HOLDER), 0);
    }
}
