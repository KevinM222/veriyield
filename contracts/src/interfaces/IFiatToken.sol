// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

/// @notice Circle FiatToken mint controls. Used only by fork tests and the
/// fork deploy script to create USDC without a private key or real funds.
interface IFiatToken {
    function masterMinter() external view returns (address);
    function configureMinter(address minter, uint256 allowance) external returns (bool);
    function mint(address to, uint256 amount) external returns (bool);
}
