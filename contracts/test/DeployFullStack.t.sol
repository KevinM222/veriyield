// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {DeployFullStack} from "../script/DeployFullStack.s.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @notice Full-stack simulation stays end to end. Later phases refuse to run early.
contract DeployFullStackTest is Test {
    using stdJson for string;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
    }

    function test_simulationEnablesKeeperEndToEnd() public {
        string memory candidate = "./deployments/fullstack-all.candidate.json";
        if (vm.exists(candidate)) vm.removeFile(candidate);
        DeployFullStack script = new DeployFullStack();
        script.runPhaseTo("all", candidate);
        string memory json = vm.readFile(candidate);
        address keeper = json.readAddress(".keeper");
        address guard = json.readAddress(".guard");
        address module = json.readAddress(".guardianModule");
        assertTrue(AllocatorGuard(guard).allocators(keeper));
        assertTrue(GuardianModule(module).twoKeyShutdown());
        vm.removeFile(candidate);
    }

    function test_postDelayRefusesBeforeScheduleAndBeforeDelay() public {
        string memory candidate = "./deployments/fullstack-phases.candidate.json";
        if (vm.exists(candidate)) vm.removeFile(candidate);
        DeployFullStack script = new DeployFullStack();
        script.runPhaseTo("deploy", candidate);
        vm.expectRevert(DeployFullStack.NotReady.selector);
        script.runPhaseTo("post-delay", candidate);

        script.runPhaseTo("schedule", candidate);
        string memory json = vm.readFile(candidate);
        TimelockController tl = TimelockController(payable(json.readAddress(".timelock72")));
        bytes memory propose = abi.encodeCall(AllocatorGuard.proposeAllocator, (json.readAddress(".keeper")));
        bytes32 id = tl.hashOperation(json.readAddress(".guard"), 0, propose, bytes32(0), script.KEEPER_SALT());
        vm.expectRevert(abi.encodeWithSelector(DeployFullStack.DelayPending.selector, tl.getTimestamp(id)));
        script.runPhaseTo("post-delay", candidate);

        vm.warp(tl.getTimestamp(id));
        script.runPhaseTo("post-delay", candidate);
        script.runPhaseTo("confirm", candidate);
        assertTrue(AllocatorGuard(json.readAddress(".guard")).allocators(json.readAddress(".keeper")));
        assertTrue(GuardianModule(json.readAddress(".guardianModule")).twoKeyShutdown());
        vm.removeFile(candidate);
    }

    function test_candidatePathRefusesLiveManifestsAndNonCandidateNames() public {
        DeployFullStack script = new DeployFullStack();
        vm.expectRevert(
            abi.encodeWithSelector(DeployFullStack.BadCandidatePath.selector, "./deployments/base-sepolia.json")
        );
        script.runPhaseTo("deploy", "./deployments/base-sepolia.json");

        vm.expectRevert(
            abi.encodeWithSelector(DeployFullStack.BadCandidatePath.selector, "deployments/ethereum.json")
        );
        script.runPhaseTo("deploy", "deployments/ethereum.json");

        vm.expectRevert(
            abi.encodeWithSelector(DeployFullStack.BadCandidatePath.selector, "./deployments/fullstack-live.json")
        );
        script.runPhaseTo("deploy", "./deployments/fullstack-live.json");
    }

    function test_amoyRpcPathRevertsAmoySkipped() public {
        vm.createSelectFork(vm.envOr("AMOY_RPC_URL", string("https://polygon-amoy-bor-rpc.publicnode.com")));
        assertEq(block.chainid, 80002);
        DeployFullStack script = new DeployFullStack();
        vm.expectRevert(DeployFullStack.AmoySkipped.selector);
        script.runPhaseTo("deploy", "./deployments/fullstack-amoy.candidate.json");
    }

    function test_candidatePathResolvesASymlinkToTheLiveManifest() public {
        string memory link = "./deployments/fullstack-symlink.candidate.json";
        if (vm.exists(link)) vm.removeFile(link);
        string[] memory cmd = new string[](4);
        cmd[0] = "ln";
        cmd[1] = "-s";
        cmd[2] = "base-sepolia.json";
        cmd[3] = link;
        vm.ffi(cmd);

        DeployFullStack script = new DeployFullStack();
        vm.expectRevert(abi.encodeWithSelector(DeployFullStack.BadCandidatePath.selector, link));
        script.runPhaseTo("deploy", link);

        string[] memory rm = new string[](3);
        rm[0] = "rm";
        rm[1] = "-f";
        rm[2] = link;
        vm.ffi(rm);
    }
}
