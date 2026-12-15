// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IReceiver} from "./interfaces/IReceiver.sol";

/// @title CreSimThrowaway
/// @notice Throwaway CRE consumer for `cre workflow simulate --broadcast`.
/// It allow-lists the simulation forwarder and nothing else. It is not
/// {VeriYieldCreReceiver}, it holds no tokens, and it cannot be granted the
/// trader or allocator role: {CreSimGuard} rejects any contract whose
/// `isForwarder` returns true for the simulation forwarder.
contract CreSimThrowaway is IReceiver {
    address public immutable SIM_FORWARDER;

    error NotForwarder();
    error BadParams();

    constructor(address simForwarder) {
        if (simForwarder == address(0)) revert BadParams();
        SIM_FORWARDER = simForwarder;
    }

    function isForwarder(address who) external view returns (bool) {
        return who == SIM_FORWARDER;
    }

    function onReport(bytes calldata, bytes calldata) external view {
        if (msg.sender != SIM_FORWARDER) revert NotForwarder();
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IReceiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    receive() external payable {
        revert BadParams();
    }
}
