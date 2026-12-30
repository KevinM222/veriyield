// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @title TestnetSequencerBypass
/// @notice Stand-in for a Chainlink L2 sequencer uptime feed.
/// Base, Arbitrum, and Optimism Sepolia have no official sequencer feed (the
/// mainnet feed address has no code there). This contract answers "sequencer
/// up" with a fresh `updatedAt`. It reverts on every EVM mainnet chain id so
/// it cannot be deployed on a mainnet or a mainnet fork. The mainnet deposit
/// hook never reads it: that profile pins the chain's sequencer feed.
contract TestnetSequencerBypass {
    error MainnetBlocked(uint256 chainId);

    uint256 public constant BASE_MAINNET = 8453;

    constructor() {
        if (
            block.chainid == 1 || block.chainid == 8453 || block.chainid == 42161 || block.chainid == 10
                || block.chainid == 137 || block.chainid == 43114
        ) revert MainnetBlocked(block.chainid);
    }

    function isTestnetSequencerBypass() external pure returns (bool) {
        return true;
    }

    function description() external pure returns (string memory) {
        return "VeriYield testnet sequencer bypass";
    }

    function decimals() external pure returns (uint8) {
        return 0;
    }

    /// @dev answer 0 = up. Grace has already elapsed. updatedAt is this block.
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 0, block.timestamp - 2 hours, block.timestamp, 1);
    }
}
