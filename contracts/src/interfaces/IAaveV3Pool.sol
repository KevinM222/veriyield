// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

/// @notice Minimal Aave v3 Pool surface used by the lender. The supply-cap bit
/// layout matches Aave's ReserveConfiguration (and the pinned tokenized-aave-v3 template).
interface IAaveV3Pool {
    struct ReserveConfigurationMap {
        uint256 data;
    }

    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;

    function withdraw(address asset, uint256 amount, address to) external returns (uint256);

    function getConfiguration(address asset) external view returns (ReserveConfigurationMap memory);

    function getVirtualUnderlyingBalance(address asset) external view returns (uint128);

    /// @dev Unbacked shortfall for a reserve. Zero on deployments that omit it.
    function getReserveDeficit(address asset) external view returns (uint256);
}
