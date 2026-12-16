// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TestnetConstants} from "../testnet/TestnetConstants.sol";

/// @notice Guardrail on `setTrader` and `setAllocator`. TL72, and two-key on
/// the paths that already require it, is the real boundary. This check only
/// refuses a contract that does not clearly say it has not allow-listed the
/// Base Sepolia simulation forwarder. An EOA is allowed. A keeper EOA is a
/// legitimate allocator.
library CreSimGuard {
    /// @dev Enough for a normal `isForwarder` view. A contract that burns more
    /// than this fails the call and is refused. A proxy whose `isForwarder`
    /// is a fallback plus a delegatecall often exceeds this stipend, so that
    /// contract needs its own cheap `isForwarder` that returns false.
    uint256 internal constant PROBE_GAS = 50_000;

    error SimForwarder();

    function rejectSimReceiver(address who) internal view {
        if (who.code.length == 0) return;
        (bool ok, bytes memory data) = who.staticcall{gas: PROBE_GAS}(
            abi.encodeWithSignature("isForwarder(address)", TestnetConstants.CRE_SIM_FORWARDER)
        );
        if (!ok || data.length != 32) revert SimForwarder();
        if (abi.decode(data, (bool))) revert SimForwarder();
    }
}
