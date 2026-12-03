// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @notice Base Sepolia addresses confirmed with eth_call against
/// https://sepolia.base.org on 2026-11-30. Do not point the mainnet profile here.
library TestnetConstants {
    uint256 internal constant CHAIN_ID = 84532;

    /// @dev Faucet USDC. symbol "USDC", decimals 6, owner is the minter.
    address internal constant USDC = 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f;
    address internal constant USDC_OWNER = 0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc;

    /// @dev Aave v3 pool proxy. `getReserveDeficit(USDC)` returned 0.
    address internal constant AAVE_POOL = 0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27;

    /// @dev aBasSepUSDC. UNDERLYING_ASSET_ADDRESS is USDC above.
    address internal constant AUSDC = 0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC;

    /// @dev Chainlink USDC/USD proxy. description "USDC / USD", decimals 8.
    /// The answer and `updatedAt` move. The deposit hook rejects a round when
    /// `block.timestamp - updatedAt` is greater than {BaseConstants.STALENESS}
    /// (25 hours). `script/VerifyLiveSepolia.s.sol` reads the live round.
    address internal constant USDC_USD_FEED = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;

    uint256 internal constant DELAY = 60;
    uint256 internal constant DEPOSIT_CAP = 1_000_000 * 1e6;
    uint256 internal constant SEED = 10 * 1e6;
}
