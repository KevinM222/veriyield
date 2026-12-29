// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @notice Minimal Yearn factory stand-in for the Base Sepolia fee proof.
/// TokenizedStrategy reads `protocol_fee_config()` on each fee charge.
/// Protocol fee stays 0. This is not Yearn's factory.
contract TestnetFeeFactory {
    function protocol_fee_config() external pure returns (uint16 feeBps, address recipient) {
        return (0, address(0));
    }
}
