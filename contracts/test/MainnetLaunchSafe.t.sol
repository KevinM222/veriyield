// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {SystemTest} from "./System.sol";
import {BuildMainnetLaunchSafe} from "../script/BuildMainnetLaunchSafe.s.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";

/// @notice Mainnet launch Safe builder calldata matches the owner path.
contract MainnetLaunchSafeTest is SystemTest {
    function test_launchSafeCalldataMatchesTheOwnerPath() public {
        BuildMainnetLaunchSafe builder = new BuildMainnetLaunchSafe();
        bytes memory unpause = abi.encodeCall(OracleDepositHook.unpauseDeposits, ());
        uint256 delay = TimelockController(payable(tl48)).getMinDelay();
        bytes32 salt = builder.UNPAUSE_SALT();

        assertEq(
            builder.scheduleUnpauseCalldata(tl48, hookAddr),
            abi.encodeCall(TimelockController.schedule, (hookAddr, uint256(0), unpause, bytes32(0), salt, delay))
        );
        assertEq(
            builder.executeUnpauseCalldata(tl48, hookAddr),
            abi.encodeCall(TimelockController.execute, (hookAddr, uint256(0), unpause, bytes32(0), salt))
        );
        assertEq(builder.enableTwoKeyCalldata(), abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ()));
    }
}
