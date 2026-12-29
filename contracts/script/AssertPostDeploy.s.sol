// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {PostDeployAssertions} from "../src/launch/PostDeployAssertions.sol";
import {DeployFork} from "./DeployFork.s.sol";

/// @notice Re-runs the post-deploy checklist.
/// With LAUNCH_ADDRESS set, checks that deployment on the active fork.
/// Without it, deploys a fresh system on the fork (the constructor checks too).
contract AssertPostDeploy is Script {
    error BroadcastDisabled();

    function run() external {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        address existing = vm.envOr("LAUNCH_ADDRESS", address(0));
        if (existing == address(0)) {
            VeriYieldLaunch launch = new DeployFork().run();
            console2.log("assertions passed for", address(launch));
            return;
        }

        string memory rpc = vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org"));
        vm.createSelectFork(rpc);
        vm.activeFork();
        if (block.chainid != BaseConstants.CHAIN_ID) revert BroadcastDisabled();
        _check(VeriYieldLaunch(existing));
        console2.log("assertions passed for", existing);
    }

    function _check(VeriYieldLaunch launch) internal {
        new PostDeployAssertions()
            .assertAll(
                PostDeployAssertions.System({
                    launch: address(launch),
                    ownerSafe: launch.ownerSafe(),
                    guardian: launch.guardian(),
                    allocator: launch.allocator(),
                    vault: launch.vault(),
                    strategy: launch.strategy(),
                    lock: launch.strategyLock(),
                    roleManager: launch.roleManager(),
                    hook: launch.hook(),
                    guard: launch.allocatorGuard(),
                    guardianModule: launch.guardianModule(),
                    reporter: launch.reporter(),
                    timelock48: launch.timelock48(),
                    timelock72: launch.timelock72(),
                    expectedPerformanceFee: launch.performanceFeeBps(),
                    expectedMinIdle: launch.minIdle(),
                    expectedMinIdleBps: launch.minIdleBps()
                })
            );
    }
}
