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

    /// @dev Canonical OP-stack WETH. symbol "WETH", decimals 18.
    address internal constant WETH = 0x4200000000000000000000000000000000000006;

    /// @dev Uniswap v3 SwapRouter02 on Base Sepolia. Confirmed by code size.
    address internal constant SWAP_ROUTER_02 = 0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4;

    /// @dev Uniswap v3 factory and position manager on Base Sepolia.
    address internal constant UNISWAP_V3_FACTORY = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24;
    address internal constant UNISWAP_POSITION_MANAGER = 0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2;

    /// @dev Chainlink CRE KeystoneForwarder. Production delivery on Base Sepolia.
    /// This is the only forwarder a funded receiver may allow-list.
    address internal constant CRE_FORWARDER = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
    /// @dev Simulation forwarder on Base Sepolia. `report` is permissionless.
    /// A receiver that can trade must not allow-list it. `DeployCreSimReceiver`
    /// deploys a separate receiver, with no roles and no funds, for
    /// `cre workflow simulate --broadcast`.
    address internal constant CRE_SIM_FORWARDER = 0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5;
    /// @dev Chainlink chain selector for Base Sepolia. Reports must carry this
    /// value or the receiver discards them.
    uint64 internal constant CRE_CHAIN_SELECTOR = 10_344_971_235_874_465_080;

    /// @dev Chainlink ETH/USD proxy. description "ETH / USD", decimals 8.
    address internal constant ETH_USD_FEED = 0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1;

    /// @dev Chainlink USDC/USD proxy. description "USDC / USD", decimals 8.
    /// The answer and `updatedAt` move. The deposit hook rejects a round when
    /// `block.timestamp - updatedAt` is greater than {BaseConstants.STALENESS}
    /// (25 hours). `script/VerifyLiveSepolia.s.sol` reads the live round.
    address internal constant USDC_USD_FEED = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;

    uint256 internal constant DELAY = 60;
    uint256 internal constant DEPOSIT_CAP = 1_000_000 * 1e6;
    uint256 internal constant SEED = 10 * 1e6;
}
