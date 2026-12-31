// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {FeeMintSepolia, FeeMintRunner} from "../script/FeeMintSepolia.s.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";

interface IFeeShares {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Broadcast and chain gates. No RPC.
contract FeeMintSepoliaGuardTest is Test {
    function test_mainnetIsBlocked() public {
        FeeMintSepolia script = new FeeMintSepolia();
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(FeeMintSepolia.MainnetBlocked.selector);
        script.run();
    }

    function test_broadcastRefusedUnlessFlagIsSet() public {
        FeeMintSepolia script = new FeeMintSepolia();
        vm.expectRevert(FeeMintSepolia.BroadcastRefused.selector);
        script.runAs(true);
    }

    function test_strangerCannotConfigureTheFeeRunner() public {
        FeeMintRunner runner = new FeeMintRunner(address(0), address(0xBEEF));
        assertEq(runner.owner(), address(this));
        vm.prank(address(0xBAD));
        vm.expectRevert(FeeMintRunner.NotOwner.selector);
        runner.configure(0);
    }

    function test_strangerCannotBindDonateOrReportOnTheFeeRunner() public {
        FeeMintRunner runner = new FeeMintRunner(address(0), address(0xBEEF));
        vm.startPrank(address(0xBAD));
        vm.expectRevert(FeeMintRunner.NotOwner.selector);
        runner.bind(address(0xB0B));
        vm.expectRevert(FeeMintRunner.NotOwner.selector);
        runner.depositAndDonate(1, 1);
        vm.expectRevert(FeeMintRunner.NotOwner.selector);
        runner.report();
        vm.stopPrank();
    }
}

/// @notice Simulated fee mint on a Base Sepolia fork. No broadcast.
contract FeeMintSepoliaForkTest is Test {
    function test_forkFeeMintSendsSharesToTheSafe() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        FeeMintSepolia script = new FeeMintSepolia();
        uint256 minted = script.run();
        assertGt(minted, 0);
        assertEq(IStrategyControl(script.strategy()).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(IStrategyControl(script.strategy()).performanceFeeRecipient(), script.ownerSafe());
        assertEq(IFeeShares(script.strategy()).balanceOf(script.ownerSafe()), minted);
        assertGt(script.ownerSafe().code.length, 0);
        (bool ok, bytes memory data) = script.ownerSafe().staticcall(abi.encodeWithSignature("getThreshold()"));
        assertTrue(ok);
        assertGe(abi.decode(data, (uint256)), 2);
        assertGt(script.profit(), 0);
    }
}
