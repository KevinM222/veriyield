// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {ChainConfig} from "../src/libraries/ChainConfig.sol";

contract MockSafe {
    uint256 internal immutable _threshold;

    constructor(uint256 threshold_) {
        _threshold = threshold_;
    }

    function getThreshold() external view returns (uint256) {
        return _threshold;
    }
}

/// @notice Profiles that do not need a fork. Chain id here is Anvil's 31337.
contract M4UnitTest is Test {
    function test_timelockRejectsOpenExecutorAndShortDelay() public {
        address[] memory proposers = new address[](1);
        proposers[0] = address(0xB0B);
        address[] memory openExec = new address[](1);
        openExec[0] = address(0);
        vm.expectRevert(VeriYieldTimelock.OpenExecutor.selector);
        new VeriYieldTimelock(48 hours, proposers, openExec, address(this), 48 hours);

        vm.expectRevert(abi.encodeWithSelector(VeriYieldTimelock.DelayBelowFloor.selector, 1, 48 hours));
        new VeriYieldTimelock(1, proposers, proposers, address(this), 48 hours);
    }

    function test_safeThresholdOneCannotEnableTwoKey() public {
        MockSafe low = new MockSafe(1);
        GuardianModule gm = new GuardianModule(
            address(low), address(0xB0B), address(0xB0B1), address(0xB0B2), address(0xB0B3), address(this), false, true
        );
        vm.prank(address(low));
        vm.expectRevert(GuardianModule.SafeThreshold.selector);
        gm.enableTwoKeyShutdown();

        MockSafe ok = new MockSafe(2);
        GuardianModule gm2 = new GuardianModule(
            address(ok), address(0xB0B), address(0xB0B1), address(0xB0B2), address(0xB0B3), address(this), false, true
        );
        vm.prank(address(ok));
        gm2.enableTwoKeyShutdown();
        assertTrue(gm2.twoKeyShutdown());
        assertTrue(gm2.requiresLooseningConfirm());
    }

    function test_testnetModeDoesNotAlsoEnforceThreshold() public {
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(
            address(0xB0B1),
            address(0xB0B),
            address(0xB0B2),
            address(0xB0B3),
            address(0xB0B4),
            address(this),
            true,
            true
        );
    }

    function test_mainnetProfilePinsRealFeedsOnThisChain() public {
        TestnetSequencerBypass bypass = new TestnetSequencerBypass();
        OracleDepositHook pinned = new OracleDepositHook(
            address(0xB0B1), address(0xB0B2), address(0xB0B3), address(bypass), address(bypass), 0, true, false
        );
        assertFalse(pinned.TESTNET_PROFILE());
        assertFalse(pinned.launchUnpaused());
        assertEq(address(pinned.priceFeed()), BaseConstants.USDC_USD_FEED);
        assertEq(address(pinned.sequencerFeed()), BaseConstants.SEQUENCER_FEED);

        OracleDepositHook testnet = new OracleDepositHook(
            address(0xB0B1),
            address(0xB0B2),
            address(0xB0B3),
            BaseConstants.USDC_USD_FEED,
            address(bypass),
            1_000e6,
            true,
            true
        );
        assertTrue(testnet.TESTNET_PROFILE());
        assertEq(address(testnet.sequencerFeed()), address(bypass));
        assertTrue(testnet.launchUnpaused());
    }

    function test_unknownChainRevertsInsteadOfBaseFallback() public {
        vm.chainId(8454);
        vm.expectRevert(abi.encodeWithSelector(ChainConfig.UnknownChain.selector, uint256(8454)));
        new OracleDepositHook(
            address(0xB0B1), address(0xB0B2), address(0xB0B3), address(0), address(0), 0, false, false
        );
    }

    function test_testnetProfileRejectsAFeedThatIsNotTheBypass() public {
        vm.expectRevert(OracleDepositHook.NotTimelock.selector);
        new OracleDepositHook(
            address(0xB0B1), address(0xB0B2), address(0xB0B3), address(0xB0B4), address(0xB0B5), 0, false, true
        );
    }

    function test_mainnetGuardBlocksBroadcastWithoutTheFlag() public {
        MainnetGuard.assertBroadcastAllowed(8453, false, false);
        MainnetGuard.assertBroadcastAllowed(84532, true, false);
        GuardProbe probe = new GuardProbe();
        vm.expectRevert(MainnetGuard.MainnetBlocked.selector);
        probe.check(8453, true, false);
    }
}

contract GuardProbe {
    function check(uint256 chainId, bool broadcast, bool allow) external pure {
        MainnetGuard.assertBroadcastAllowed(chainId, broadcast, allow);
    }
}
