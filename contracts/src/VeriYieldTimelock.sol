// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @title VeriYieldTimelock
/// @notice OpenZeppelin TimelockController with a delay floor and no open executor.
/// Production launch uses a 172800 second floor and a 259200 second floor. The
/// testnet profile passes a 60 second floor explicitly. `updateDelay` cannot go
/// under the floor, and
/// EXECUTOR_ROLE cannot be granted to address(0) (OZ treats that as open execution).
contract VeriYieldTimelock is TimelockController {
    uint256 public immutable floor;

    error DelayBelowFloor(uint256 delay, uint256 floor);
    error OpenExecutor();

    constructor(uint256 minDelay, address[] memory proposers, address[] memory executors, address admin, uint256 floor_)
        TimelockController(minDelay, proposers, executors, admin)
    {
        if (minDelay < floor_) revert DelayBelowFloor(minDelay, floor_);
        floor = floor_;
    }

    function updateDelay(uint256 newDelay) public override {
        if (newDelay < floor) revert DelayBelowFloor(newDelay, floor);
        super.updateDelay(newDelay);
    }

    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        if (role == EXECUTOR_ROLE && account == address(0)) revert OpenExecutor();
        return super._grantRole(role, account);
    }
}
