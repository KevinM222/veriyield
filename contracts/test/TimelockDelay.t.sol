// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {MainnetReadiness} from "../src/launch/MainnetReadiness.sol";
import {PostDeployAssertions} from "../src/launch/PostDeployAssertions.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";

/// @notice Mainnet launch delays are on-chain minimums. A 60 second delay is a
/// testnet profile value and cannot pass the mainnet launch or its assertions.
contract TimelockDelayTest is SystemTest {
    function test_mainnetLaunchDeploysTimelockMinDelays() public view {
        assertEq(block.chainid, BaseConstants.CHAIN_ID);
        assertEq(BaseConstants.TIMELOCK_48_MIN_DELAY, 172_800);
        assertEq(BaseConstants.TIMELOCK_72_MIN_DELAY, 259_200);
        assertEq(launch.timelock48Delay(), 172_800);
        assertEq(launch.timelock72Delay(), 259_200);
        assertGe(TimelockController(payable(tl48)).getMinDelay(), 172_800);
        assertGe(TimelockController(payable(tl72)).getMinDelay(), 259_200);
        assertEq(TimelockController(payable(tl48)).getMinDelay(), 172_800);
        assertEq(TimelockController(payable(tl72)).getMinDelay(), 259_200);
        assertEq(VeriYieldTimelock(payable(tl48)).floor(), 172_800);
        assertEq(VeriYieldTimelock(payable(tl72)).floor(), 259_200);
    }

    function test_mainnetLaunchRejectsSixtySecondTimelock48() public {
        VeriYieldLaunch.Config memory config = launch.defaultConfig(owner, guardian, allocator);
        config.timelock48Delay = 60;
        vm.expectRevert(
            abi.encodeWithSelector(MainnetReadiness.ShortDelay.selector, uint256(48), uint256(60), uint256(172_800))
        );
        new VeriYieldLaunch(config);
    }

    function test_mainnetLaunchRejectsSixtySecondTimelock72() public {
        VeriYieldLaunch.Config memory config = launch.defaultConfig(owner, guardian, allocator);
        config.timelock72Delay = 60;
        vm.expectRevert(
            abi.encodeWithSelector(MainnetReadiness.ShortDelay.selector, uint256(72), uint256(60), uint256(259_200))
        );
        new VeriYieldLaunch(config);
    }

    function test_postDeployAssertionsRejectShortTimelockDelay() public {
        PostDeployAssertions.System memory system = _system();
        PostDeployAssertions assertions = new PostDeployAssertions();
        vm.mockCall(tl72, abi.encodeWithSignature("getMinDelay()"), abi.encode(uint256(60)));
        vm.expectRevert(abi.encodeWithSelector(PostDeployAssertions.AssertionFailed.selector, "delay"));
        assertions.assertAll(system);
    }

    function test_postDeployAssertionsRejectShortTimelock48Delay() public {
        PostDeployAssertions.System memory system = _system();
        PostDeployAssertions assertions = new PostDeployAssertions();
        vm.mockCall(tl48, abi.encodeWithSignature("getMinDelay()"), abi.encode(uint256(60)));
        vm.expectRevert(abi.encodeWithSelector(PostDeployAssertions.AssertionFailed.selector, "delay"));
        assertions.assertAll(system);
    }

    function test_longerMainnetDelayStillPassesAssertions() public {
        VeriYieldLaunch.Config memory config = launch.defaultConfig(owner, guardian, allocator);
        config.timelock48Delay = 172_800 + 1;
        config.timelock72Delay = 259_200 + 1;
        VeriYieldLaunch deployed = _deploy(config);
        assertGe(TimelockController(payable(deployed.timelock48())).getMinDelay(), 172_800);
        assertGe(TimelockController(payable(deployed.timelock72())).getMinDelay(), 259_200);
        assertEq(VeriYieldTimelock(payable(deployed.timelock48())).floor(), 172_800);
        assertEq(VeriYieldTimelock(payable(deployed.timelock72())).floor(), 259_200);
    }

    function test_profileGateRefusesShortDelayOnMainnetAndAllowsTestnet() public view {
        MainnetReadiness.requireProfileDelays(true, BaseConstants.CHAIN_ID, 172_800, 259_200);
        MainnetReadiness.requireProfileDelays(false, TestnetConstants.CHAIN_ID, 60, 60);

        try this.externalRequire(true, TestnetConstants.CHAIN_ID, 60, 259_200) {
            revert("mainnet profile accepted 60s");
        } catch {}
        try this.externalRequire(false, BaseConstants.CHAIN_ID, 172_800, 60) {
            revert("chain 8453 accepted 60s");
        } catch {}
    }

    function externalRequire(bool mainnetProfile, uint256 chainId, uint256 delay48, uint256 delay72) external pure {
        MainnetReadiness.requireProfileDelays(mainnetProfile, chainId, delay48, delay72);
    }

    function test_timelockConstructorRejectsSixtySecondsUnderMainnetFloor() public {
        address[] memory proposers = new address[](1);
        proposers[0] = owner;
        vm.expectRevert(abi.encodeWithSelector(VeriYieldTimelock.DelayBelowFloor.selector, uint256(60), uint256(172_800)));
        new VeriYieldTimelock(60, proposers, proposers, address(this), 172_800);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldTimelock.DelayBelowFloor.selector, uint256(60), uint256(259_200)));
        new VeriYieldTimelock(60, proposers, proposers, address(this), 259_200);
    }

    function _system() internal view returns (PostDeployAssertions.System memory) {
        return PostDeployAssertions.System({
            launch: address(launch),
            ownerSafe: owner,
            guardian: guardian,
            allocator: allocator,
            vault: vaultAddr,
            strategy: strategyAddr,
            lock: lockAddr,
            roleManager: rmAddr,
            hook: hookAddr,
            guard: guardAddr,
            guardianModule: gmAddr,
            reporter: reporterAddr,
            timelock48: tl48,
            timelock72: tl72,
            expectedPerformanceFee: launch.performanceFeeBps(),
            expectedMinIdle: launch.minIdle(),
            expectedMinIdleBps: launch.minIdleBps()
        });
    }

    function _deploy(VeriYieldLaunch.Config memory config) internal returns (VeriYieldLaunch deployed) {
        uint64 nonce = vm.getNonce(address(this));
        address predicted = vm.computeCreateAddress(address(this), nonce);
        mintUsdc(predicted, BaseConstants.SEED);
        deployed = new VeriYieldLaunch(config);
    }
}
