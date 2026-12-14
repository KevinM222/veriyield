// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title IReceiver
/// @notice Chainlink CRE / Keystone consumer entrypoint.
/// @dev `metadata` is `abi.encodePacked(bytes32 workflowId, bytes10 workflowName, address workflowOwner)`
/// (62 bytes). Production `KeystoneForwarder` appends a `bytes2` report id, so the
/// same identity is also delivered as 64 bytes. The report body is the workflow's
/// own ABI payload. This interface does not carry Data Streams bytes.
interface IReceiver is IERC165 {
    function onReport(bytes calldata metadata, bytes calldata report) external;
}
