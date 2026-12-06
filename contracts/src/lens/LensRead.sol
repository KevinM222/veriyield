// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @title LensRead
/// @notice Gas-capped staticcalls for the read-only lens.
/// A revert, an out-of-gas subcall, dirty ABI padding, or empty code becomes
/// `(false, 0)`. None of these helpers revert, so one broken component cannot
/// take down the whole read.
library LensRead {
    /// @dev Enough for a Chainlink proxy round and a vault storage read.
    /// A component that burns more than this fails closed.
    uint256 internal constant GAS = 250_000;

    function uint256Of(address target, bytes memory data) internal view returns (bool ok, uint256 value) {
        bytes memory ret = _call(target, data);
        if (ret.length < 32) return (false, 0);
        return (true, _word(ret, 0));
    }

    function addressOf(address target, bytes memory data) internal view returns (bool ok, address value) {
        (bool got, uint256 word) = uint256Of(target, data);
        if (!got || word > type(uint160).max) return (false, address(0));
        return (true, address(uint160(word)));
    }

    function boolOf(address target, bytes memory data) internal view returns (bool ok, bool value) {
        (bool got, uint256 word) = uint256Of(target, data);
        if (!got || word > 1) return (false, false);
        return (true, word == 1);
    }

    function uint8Of(address target, bytes memory data) internal view returns (bool ok, uint8 value) {
        (bool got, uint256 word) = uint256Of(target, data);
        if (!got || word > type(uint8).max) return (false, 0);
        return (true, uint8(word));
    }

    /// @dev Chainlink `latestRoundData`. Dirty `uint80` padding is a failed read, not a revert.
    function roundOf(address feed)
        internal
        view
        returns (
            bool ok,
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        bytes memory ret = _call(feed, abi.encodeWithSignature("latestRoundData()"));
        if (ret.length < 160) return (false, 0, 0, 0, 0, 0);
        uint256 w0 = _word(ret, 0);
        uint256 w4 = _word(ret, 4);
        if (w0 > type(uint80).max || w4 > type(uint80).max) return (false, 0, 0, 0, 0, 0);
        roundId = uint80(w0);
        answer = _asInt(_word(ret, 1));
        startedAt = _word(ret, 2);
        updatedAt = _word(ret, 3);
        answeredInRound = uint80(w4);
        ok = true;
    }

    /// @dev `strategies(address) -> (activation, lastReport, currentDebt, maxDebt)`.
    function strategyOf(address vault, address strategy)
        internal
        view
        returns (bool ok, uint256 activation, uint256 lastReport, uint256 currentDebt, uint256 maxDebt)
    {
        bytes memory ret = _call(vault, abi.encodeWithSignature("strategies(address)", strategy));
        if (ret.length < 128) return (false, 0, 0, 0, 0);
        return (true, _word(ret, 0), _word(ret, 1), _word(ret, 2), _word(ret, 3));
    }

    /// @dev Yearn `get_default_queue`. More than 10 entries is rejected rather than truncated.
    function queueOf(address vault) internal view returns (bool ok, address[] memory list) {
        bytes memory ret = _call(vault, abi.encodeWithSignature("get_default_queue()"));
        if (ret.length < 64 || _word(ret, 0) != 32) return (false, list);
        uint256 len = _word(ret, 1);
        if (len > 10 || ret.length < 64 + len * 32) return (false, list);
        list = new address[](len);
        for (uint256 i; i < len; i++) {
            uint256 word = _word(ret, 2 + i);
            if (word > type(uint160).max) return (false, new address[](0));
            list[i] = address(uint160(word));
        }
        return (true, list);
    }

    /// @dev `PpsCheckpoint.window`. Six words; the last is `uint8` decimals.
    function windowOf(address checkpoint, address vault)
        internal
        view
        returns (
            bool ok,
            uint256 count,
            uint256 ppsThen,
            uint256 ppsNow,
            uint256 startedAt,
            uint256 endedAt,
            uint8 decimals
        )
    {
        bytes memory ret = _call(checkpoint, abi.encodeWithSignature("window(address)", vault));
        if (ret.length < 192) return (false, 0, 0, 0, 0, 0, 0);
        uint256 dec = _word(ret, 5);
        if (dec > type(uint8).max) return (false, 0, 0, 0, 0, 0, 0);
        return (true, _word(ret, 0), _word(ret, 1), _word(ret, 2), _word(ret, 3), _word(ret, 4), uint8(dec));
    }

    function _call(address target, bytes memory data) private view returns (bytes memory ret) {
        if (target.code.length == 0) return ret;
        bool ok;
        (ok, ret) = target.staticcall{gas: GAS}(data);
        if (!ok) return new bytes(0);
    }

    function _word(bytes memory ret, uint256 index) private pure returns (uint256 w) {
        assembly {
            w := mload(add(add(ret, 32), mul(index, 32)))
        }
    }

    /// @dev Reinterpret bits. `int256(uint256)` reverts in 0.8 when the high bit is set,
    /// which is exactly how a negative Chainlink answer is encoded.
    function _asInt(uint256 w) private pure returns (int256 v) {
        assembly {
            v := w
        }
    }
}
