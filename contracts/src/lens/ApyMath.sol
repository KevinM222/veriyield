// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @title ApyMath
/// @notice Simple annualization of one price-per-share change.
///
/// `1e18` means 100% per year. Division truncates toward zero. A flat price
/// over a non-zero window is a real zero (`sufficient` is true). A zero
/// starting price, a zero duration, or a product that does not fit in
/// `int256` is not a number: the result is `(0, false)`. This function does
/// not revert and does not substitute a default rate.
library ApyMath {
    uint256 internal constant YEAR = 365 days;
    /// @dev 1e18 = 100% per year.
    uint256 internal constant WAD = 1e18;

    /// @param ppsThen Price per share at the start of the window, in the vault's own scale.
    /// @param ppsNow Price per share at the end of the window, same scale.
    /// @param elapsed Seconds between the two observations. Must be non-zero.
    /// @return apyWad Signed wad. Zero when `sufficient` is false, and also when the price was flat.
    /// @return sufficient False when the inputs cannot produce a rate. True for a real zero.
    function realized(uint256 ppsThen, uint256 ppsNow, uint256 elapsed)
        internal
        pure
        returns (int256 apyWad, bool sufficient)
    {
        if (ppsThen == 0 || elapsed == 0) return (0, false);
        if (ppsThen > uint256(type(int256).max) || ppsNow > uint256(type(int256).max)) return (0, false);
        if (elapsed > uint256(type(int256).max)) return (0, false);

        int256 delta = int256(ppsNow) - int256(ppsThen);
        if (delta == 0) return (0, true);

        uint256 absDelta = delta < 0 ? uint256(-delta) : uint256(delta);
        // q = |ppsNow - ppsThen| * YEAR * WAD / (elapsed * ppsThen)
        if (elapsed > type(uint256).max / ppsThen) return (0, false);
        uint256 denom = elapsed * ppsThen;
        if (absDelta > type(uint256).max / YEAR) return (0, false);
        uint256 scaled = absDelta * YEAR;
        if (scaled > type(uint256).max / WAD) return (0, false);
        uint256 q = (scaled * WAD) / denom;
        if (q > uint256(type(int256).max)) return (0, false);
        if (delta < 0) return (-int256(q), true);
        return (int256(q), true);
    }
}
