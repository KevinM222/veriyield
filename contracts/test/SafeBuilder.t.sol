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
        address vault = json.readAddress(".vault");
        address keeper = json.readAddress(".keeper");
        address fee = json.readAddress(".fee");
        _assertOneSchedule(
            timelock, guard, abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper)), keccak256("veriyield.fullstack.keeper")
        );
        _assertOneSchedule(
            timelock, vault, abi.encodeCall(TestnetVault.add_strategy, (fee, false)), keccak256("veriyield.fullstack.fee")
        );
        _assertOneSchedule(
            timelock,
            vault,
            abi.encodeCall(TestnetVault.update_max_debt_for_strategy, (fee, BaseConstants.AAVE_CAP_ABS)),
            keccak256("veriyield.fullstack.fee-debt")
        );
    }

    function _assertExecute(string memory candidate) internal {
        string memory json = vm.readFile(candidate);
        address timelock = json.readAddress(".timelock72");
        address guard = json.readAddress(".guard");
        address vault = json.readAddress(".vault");
        address keeper = json.readAddress(".keeper");
        address fee = json.readAddress(".fee");
        _assertOneExecute(
            timelock, guard, abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper)), keccak256("veriyield.fullstack.keeper")
        );
        _assertOneExecute(
            timelock, vault, abi.encodeCall(TestnetVault.add_strategy, (fee, false)), keccak256("veriyield.fullstack.fee")
        );
        _assertOneExecute(
            timelock,
            vault,
            abi.encodeCall(TestnetVault.update_max_debt_for_strategy, (fee, BaseConstants.AAVE_CAP_ABS)),
            keccak256("veriyield.fullstack.fee-debt")
        );
        bytes memory built = new BuildFullStackSafe().enableTwoKeyCalldata();
        bytes memory eoa = abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ());
        assertEq(built, eoa);
    }

    function _assertOneSchedule(address timelock, address target, bytes memory data, bytes32 salt) internal {
        uint256 delay = TimelockController(payable(timelock)).getMinDelay();
        bytes memory built = new BuildFullStackSafe().scheduleCalldata(timelock, target, data, salt);
        bytes memory expected =
            abi.encodeCall(TimelockController.schedule, (target, uint256(0), data, bytes32(0), salt, delay));
        assertEq(built, expected);
    }

    function _assertOneExecute(address timelock, address target, bytes memory data, bytes32 salt) internal {
        bytes memory built = new BuildFullStackSafe().executeCalldata(timelock, target, data, salt);
        bytes memory expected = abi.encodeCall(TimelockController.execute, (target, uint256(0), data, bytes32(0), salt));
        assertEq(built, expected);
    }
}
