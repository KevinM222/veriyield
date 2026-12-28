// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Main's TestnetDirectAaveStrategy.report() returns the change versus
/// booked debt. The live v1 deployment at 0x901a...ebfd is the older 40fc749
/// build and still returns the whole balance. This test locks the source
/// behavior. It does not redeploy v1.
contract V1ReportDeltaTest is Test, TestnetDeployer {
    uint256 internal constant FORK_BLOCK = 66_747_767;
    address internal constant LIVE_V1_STRATEGY = 0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD;
    address internal constant LIVE_V1_VAULT = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;

    function test_mainSourceReportsTheDelta() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        uint256 seed = TestnetConstants.SEED;
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), seed));
        require(ok, "seed mint");

        TestnetDeployment memory d = _deploy(
            address(this), makeAddr("delta-owner"), makeAddr("delta-guardian"), makeAddr("delta-allocator"), seed, address(0)
        );
        TestnetVault vault = TestnetVault(d.vault);
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(d.strategy);

        address user = makeAddr("delta-user");
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", user, 1_000e6));
        require(ok, "user mint");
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
        assertLt(profit, booked, "delta must not equal the whole booked balance");
    }

    function test_liveV1StrategyStillReturnsTheWholeBalance() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        require(LIVE_V1_STRATEGY.code.length > 0, "v1 strategy");

        TestnetDirectAaveStrategy live = TestnetDirectAaveStrategy(LIVE_V1_STRATEGY);
        uint256 estimated = live.estimatedAssets();
        (uint256 profit, uint256 loss) = live.report();
        // Deployed 40fc749 build: profit is the live balance, loss is 0.
        assertEq(profit, estimated);
        assertEq(loss, 0);

        uint256 booked = TestnetVault(LIVE_V1_VAULT).strategies(LIVE_V1_STRATEGY).current_debt;
        if (estimated >= booked && estimated - booked != estimated) {
            assertTrue(profit != estimated - booked, "live v1 still reports the whole balance");
        }
    }
}
