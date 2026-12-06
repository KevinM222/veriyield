// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {LensRead} from "./LensRead.sol";

/// @notice Shared so {VaultLens} can enforce the same window without an external call.
library CheckpointConfig {
    uint256 internal constant MIN_SPACING = 12 hours;
    uint256 internal constant CAPACITY = 16;
}

/// @title PpsCheckpoint
/// @notice Permissionless price-per-share history for one realized-APY window.
///
/// Anyone, including a keeper, may call {record}. The contract stores
/// `pricePerShare()` and `decimals()` for that vault, and it refuses a second
/// write until {MIN_SPACING} has passed. It does not compute an APY and it
/// does not accept a caller-supplied price. At most {CAPACITY} points are
/// kept; a newer point replaces the oldest.
///
/// There is no owner, no fee, and no sweep. A failed read returns false and
/// writes nothing. {TestnetKeeper} is not modified: the keeper transaction
/// that already reports can add a separate call to {record}, or anyone else can.
contract PpsCheckpoint {
    /// @dev Matches the reporter's 12h pace, so each booked report can land in the series.
    uint256 public constant MIN_SPACING = CheckpointConfig.MIN_SPACING;
    uint256 public constant CAPACITY = CheckpointConfig.CAPACITY;

    struct Series {
        uint64[16] ts;
        uint128[16] pps;
        uint8 decimals;
        uint8 count;
        uint8 next;
    }

    mapping(address vault => Series) internal _series;
    bool private _locked;

    event Checkpoint(address indexed vault, uint256 pps, uint256 timestamp);

    /// @notice Store the vault's current price per share when the spacing allows.
    /// @dev Returns false when the vault has no code, the read fails, the price
    /// does not fit in `uint128`, the previous point is younger than {MIN_SPACING},
    /// or this call reentered. A decimals change deletes the old series and stores
    /// this point as the first of a new one, which returns true. A price of zero
    /// is stored: it is a real total-loss observation, not a gap.
    function record(address vault) external returns (bool stored) {
        if (_locked) return false;
        _locked = true;
        stored = _record(vault);
        _locked = false;
    }

    /// @notice Oldest and newest stored points. `count` is 0, 1, or up to {CAPACITY}.
    /// One point reports the same price at both ends and a zero duration.
    function window(address vault)
        external
        view
        returns (
            uint256 count,
            uint256 ppsThen,
            uint256 ppsNow,
            uint256 startedAt,
            uint256 endedAt,
            uint8 decimals
        )
    {
        Series storage s = _series[vault];
        count = s.count;
        decimals = s.decimals;
        if (count == 0) return (0, 0, 0, 0, 0, 0);
        uint8 oldest = count < CAPACITY ? 0 : s.next;
        uint8 newest = _newest(s);
        ppsThen = s.pps[oldest];
        ppsNow = s.pps[newest];
        startedAt = s.ts[oldest];
        endedAt = s.ts[newest];
    }

    function _record(address vault) private returns (bool stored) {
        if (vault.code.length == 0) return false;
        (bool okP, uint256 pps) = LensRead.uint256Of(vault, abi.encodeWithSignature("pricePerShare()"));
        (bool okD, uint8 dec) = LensRead.uint8Of(vault, abi.encodeWithSignature("decimals()"));
        if (!okP || !okD || pps > type(uint128).max) return false;
        if (block.timestamp > type(uint64).max) return false;

        Series storage s = _series[vault];
        if (s.count != 0 && s.decimals != dec) delete _series[vault];
        if (s.count != 0 && block.timestamp < uint256(s.ts[_newest(s)]) + MIN_SPACING) return false;

        s.decimals = dec;
        s.ts[s.next] = uint64(block.timestamp);
        s.pps[s.next] = uint128(pps);
        s.next = uint8((uint256(s.next) + 1) % CAPACITY);
        if (s.count < CAPACITY) s.count += 1;
        emit Checkpoint(vault, pps, block.timestamp);
        stored = true;
    }

    function _newest(Series storage s) private view returns (uint8) {
        return uint8((uint256(s.next) + CAPACITY - 1) % CAPACITY);
    }
}
