// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {DeployFullStack} from "../script/DeployFullStack.s.sol";
import {BuildFullStackSafe} from "../script/BuildFullStackSafe.s.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @notice Safe builder calldata matches the calls the EOA owner path sends.
contract SafeBuilderTest is Test {
    using stdJson for string;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
    }

    function test_scheduleAndPostDelayCalldataMatchTheOwnerPath() public {
        string memory candidate = "./deployments/fullstack-safe.candidate.json";
        if (vm.exists(candidate)) vm.removeFile(candidate);
        new DeployFullStack().runPhaseTo("deploy", candidate);
        _assertSchedule(candidate);
        _assertExecute(candidate);
        vm.removeFile(candidate);
    }

    function _assertSchedule(string memory candidate) internal {
        string memory json = vm.readFile(candidate);
        address timelock = json.readAddress(".timelock72");
        address guard = json.readAddress(".guard");
        bytes memory propose = abi.encodeCall(AllocatorGuard.proposeAllocator, (json.readAddress(".keeper")));
        bytes32 salt = keccak256("veriyield.fullstack.keeper");
        uint256 delay = TimelockController(payable(timelock)).getMinDelay();
        bytes memory built = new BuildFullStackSafe().scheduleCalldata(timelock, guard, propose, salt);
        bytes memory expected =
            abi.encodeCall(TimelockController.schedule, (guard, uint256(0), propose, bytes32(0), salt, delay));
        assertEq(built, expected);
    }

    function _assertExecute(string memory candidate) internal {
        string memory json = vm.readFile(candidate);
        address vault = json.readAddress(".vault");
        bytes memory debt =
            abi.encodeCall(TestnetVault.update_max_debt_for_strategy, (json.readAddress(".fee"), BaseConstants.AAVE_CAP_ABS));
        bytes32 salt = keccak256("veriyield.fullstack.fee-debt");
        bytes memory built =
            new BuildFullStackSafe().executeCalldata(json.readAddress(".timelock72"), vault, debt, salt);
        bytes memory expected = abi.encodeCall(TimelockController.execute, (vault, uint256(0), debt, bytes32(0), salt));
        assertEq(built, expected);
        assertEq(
            abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ()), abi.encodeWithSignature("enableTwoKeyShutdown()")
        );
    }
}
