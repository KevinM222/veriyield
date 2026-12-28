// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @notice Bounded `getThreshold()` read. The staticcall gets 50,000 gas and
/// copies at most 32 bytes of returndata, so a recipient cannot grief the
/// caller with a gas loop or a huge return buffer.
library SafeThreshold {
    uint256 internal constant GAS = 50_000;

    function read(address account) internal view returns (bool ok, uint256 threshold) {
        if (account.code.length == 0) return (false, 0);
        bytes memory payload = abi.encodeWithSignature("getThreshold()");
        bool success;
        uint256 value;
        uint256 size;
        assembly {
            let ptr := mload(0x40)
            success := staticcall(GAS, account, add(payload, 0x20), mload(payload), ptr, 32)
            size := returndatasize()
            if and(success, gt(size, 31)) { value := mload(ptr) }
        }
        if (!success || size < 32) return (false, 0);
        return (true, value);
    }

    function atLeastTwo(address account) internal view returns (bool) {
        (bool ok, uint256 threshold) = read(account);
        return ok && threshold >= 2;
    }
}
