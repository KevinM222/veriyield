// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title IReceiver
/// @notice Chainlink CRE / Keystone consumer entrypoint.
/// @dev Both the production and the simulation forwarders pass 64-byte `metadata`:
/// `abi.encodePacked(bytes32 workflowId, bytes10 workflowName, address workflowOwner, bytes2 reportId)`.
/// The report body is the workflow's own ABI payload. This interface does not carry Data Streams bytes.
interface IReceiver is IERC165 {
    function onReport(bytes calldata metadata, bytes calldata report) external;
}
