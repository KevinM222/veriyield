// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IAaveV3Pool} from "../interfaces/IAaveV3Pool.sol";

/// @title TestnetDirectAaveStrategy
/// @notice Minimum Aave lender for Base Sepolia.
/// Yearn TokenizedStrategy is not deployed on Base Sepolia, and the production
/// lender delegatecalls the Base mainnet TokenizedStrategy address, which has
/// no code on Sepolia. This contract supplies the faucet USDC to the real Aave
/// v3 pool directly. It is not the mainnet strategy.
contract TestnetDirectAaveStrategy {
    using SafeERC20 for IERC20;

    address public immutable vault;
    IERC20 public immutable asset;
    IAaveV3Pool public immutable pool;
    IERC20 public immutable aToken;

    error OnlyVault();
    error WrongAsset();

    constructor(address vault_, address asset_, address pool_, address aToken_) {
        if (vault_ == address(0) || asset_ == address(0) || pool_ == address(0) || aToken_ == address(0)) {
            revert WrongAsset();
        }
        if (block.chainid == 8453) revert WrongAsset();
        vault = vault_;
        asset = IERC20(asset_);
        pool = IAaveV3Pool(pool_);
        aToken = IERC20(aToken_);
    }

    function deposit(uint256 assets, address receiver) external returns (uint256) {
        if (msg.sender != vault || receiver != vault) revert OnlyVault();
        asset.safeTransferFrom(msg.sender, address(this), assets);
        asset.forceApprove(address(pool), assets);
        pool.supply(address(asset), assets, address(this), 0);
        asset.forceApprove(address(pool), 0);
        return assets;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256) {
        if (msg.sender != vault) revert OnlyVault();
        uint256 book = aToken.balanceOf(address(this));
        if (assets > book) assets = book;
        if (assets == 0) return 0;
        return pool.withdraw(address(asset), assets, receiver);
    }

    function estimatedAssets() external view returns (uint256) {
        return _fair() + asset.balanceOf(address(this));
    }

    function totalAssets() external view returns (uint256) {
        return _fair() + asset.balanceOf(address(this));
    }

    /// @dev Reporter calls this and emits the return values in `Reported`.
    /// `profit` is the live balance, not the gain since the last report.
    /// Balances stay put. TestnetVault ignores this return and books the real
    /// delta from {estimatedAssets} inside `process_report`.
    function report() external view returns (uint256 profit, uint256 loss) {
        uint256 live = _fair() + asset.balanceOf(address(this));
        profit = live;
        loss = 0;
    }

    function _fair() internal view returns (uint256) {
        uint256 book = aToken.balanceOf(address(this));
        if (book == 0) return 0;
        (bool ok, bytes memory data) =
            address(pool).staticcall(abi.encodeWithSignature("getReserveDeficit(address)", address(asset)));
        if (!ok || data.length < 32) return book;
        uint256 deficit = abi.decode(data, (uint256));
        if (deficit == 0) return book;
        uint256 supply = aToken.totalSupply();
        if (supply == 0 || deficit >= supply) return 0;
        return book * (supply - deficit) / supply;
    }
}
