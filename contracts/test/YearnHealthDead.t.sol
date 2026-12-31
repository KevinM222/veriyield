// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

/// @notice A manifest vault or strategy with no code must fail the Yearn health check.
/// The wrapper exits 0 only when both dead-address runs make the health check exit 1.
contract YearnHealthDeadTest is Test {
    function test_deadVaultAndStrategyFailTheHealthCheck() public {
        string[] memory cmd = new string[](2);
        cmd[0] = "bash";
        cmd[1] = "script/check-yearn-health-dead.sh";
        vm.ffi(cmd);
    }
}
