// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetFactory, TestnetSystem} from "../src/testnet/TestnetSystem.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";

/// @notice Deploys the testnet profile on a Base Sepolia fork and runs the
/// deposit, allocate, report, withdraw, pause, and shutdown path against the
/// real Aave pool and the real USDC/USD proxy. No broadcast.
contract SepoliaForkTest is Test {
    function test_sepoliaProfileDepositsIntoAave() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        (bool descOk, bytes memory descData) =
            TestnetConstants.USDC_USD_FEED.staticcall(abi.encodeWithSignature("description()"));
        assertTrue(descOk);
        assertEq(abi.decode(descData, (string)), "USDC / USD");
        (bool decOk, bytes memory decData) =
            TestnetConstants.USDC_USD_FEED.staticcall(abi.encodeWithSignature("decimals()"));
        assertTrue(decOk);
        assertEq(abi.decode(decData, (uint8)), 8);
        assertEq(address(TestnetConstants.USDC).code.length > 0, true);
        assertEq(BaseConstants.SEQUENCER_FEED.code.length, 0);

        address owner = makeAddr("sep-owner");
        address guardian = makeAddr("sep-guardian");
        address allocator = makeAddr("sep-allocator");
        address payer = makeAddr("sep-payer");
        uint256 seed = TestnetConstants.SEED;
        _mint(payer, seed + 2_000e6);

        vm.startPrank(payer);
        TestnetFactory factory = new TestnetFactory();
        IERC20(TestnetConstants.USDC).approve(address(factory), seed);
        TestnetSystem system = factory.deploy(owner, guardian, allocator, seed);
        vm.stopPrank();

        OracleDepositHook hook = OracleDepositHook(system.hook());
        assertTrue(hook.TESTNET_PROFILE());
        assertEq(address(hook.priceFeed()), TestnetConstants.USDC_USD_FEED);
        assertEq(address(hook.sequencerFeed()), system.sequencerBypass());
        assertGt(hook.available_deposit_limit(payer), 0);

        TestnetVault vault = TestnetVault(system.vault());
        uint256 amount = 1_000e6;
        vm.startPrank(payer);
        IERC20(TestnetConstants.USDC).approve(address(vault), amount);
        vault.deposit(amount, payer);
        vm.stopPrank();
        assertEq(vault.balanceOf(payer), amount);
        assertGt(vault.maxDeposit(payer), 0);
        assertEq(vault.maxRedeem(payer), vault.balanceOf(payer));

        vm.startPrank(payer);
        IERC20(TestnetConstants.USDC).approve(address(vault), 100e6);
        uint256 mintedAssets = vault.mint(100e6, payer);
        vm.stopPrank();
        assertEq(mintedAssets, 100e6);
        assertEq(vault.balanceOf(payer), amount + 100e6);

        address strategy = system.strategy();
        address guard = system.allocatorGuard();
        address reporter = system.reporter();
        address gm = system.guardianModule();
        vm.prank(allocator);
        AllocatorGuard(guard).setTargetDebt(strategy, 200e6, BaseConstants.MAX_LOSS_BPS);
        assertEq(vault.debt(), 200e6);
        assertGt(IERC20(TestnetConstants.AUSDC).balanceOf(strategy), 0);
        assertEq(IERC20(TestnetConstants.USDC).allowance(strategy, TestnetConstants.AAVE_POOL), 0);

        vm.prank(payer);
        Reporter(reporter).reportStrategy(strategy);

        vm.prank(payer);
        vault.withdraw(100e6, payer, payer, 0);
        vm.prank(payer);
        vault.redeem(50e6, payer, payer, 10_000);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(payer), 2_000e6 - amount - 100e6 + 100e6 + 50e6);

        vm.prank(guardian);
        GuardianModule(gm).pauseDeposits();
        assertEq(hook.available_deposit_limit(payer), 0);

        vm.prank(guardian);
        GuardianModule(gm).shutdownVault();
        assertTrue(vault.shutdown());

        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetSystem.MainnetBlocked.selector);
        new TestnetSystem(owner, guardian, allocator, seed);
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}
