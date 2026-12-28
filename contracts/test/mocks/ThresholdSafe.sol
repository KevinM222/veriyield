// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @notice Test Safe stand-in. `getThreshold()` is the only Safe view the
/// launch and the fee lock require. Not a production wallet.
contract ThresholdSafe {
    uint256 public immutable threshold;

    constructor(uint256 threshold_) {
        threshold = threshold_;
    }

    function getThreshold() external view returns (uint256) {
        return threshold;
    }
}
