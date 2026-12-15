// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TestnetConstants} from "../testnet/TestnetConstants.sol";

/// @notice Blocks trader and allocator grants to a contract that allow-lists
/// the Base Sepolia simulation forwarder. An EOA or a contract without
/// `isForwarder` is left alone.
library CreSimGuard {
    error SimForwarder();

    function rejectSimReceiver(address who) internal view {
        if (who.code.length == 0) return;
        (bool ok, bytes memory data) =
            who.staticcall(abi.encodeWithSignature("isForwarder(address)", TestnetConstants.CRE_SIM_FORWARDER));
        if (ok && data.length >= 32 && abi.decode(data, (bool))) revert SimForwarder();
    }
}
