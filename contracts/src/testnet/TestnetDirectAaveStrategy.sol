// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IAaveV3Pool} from "../interfaces/IAaveV3Pool.sol";
import {TestnetVault} from "./TestnetVault.sol";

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
    /// @dev Guardian module. Immutable. Only this address can shut the strategy down or pull Aave funds.
    address public immutable emergencyAdmin;
    bool public shutdown;

    error OnlyVault();
    error WrongAsset();
    error NotEmergencyAdmin();
    error StrategyShutdown();

    constructor(address vault_, address asset_, address pool_, address aToken_, address emergencyAdmin_) {
        if (
            vault_ == address(0) || asset_ == address(0) || pool_ == address(0) || aToken_ == address(0)
                || emergencyAdmin_ == address(0)
        ) {
            revert WrongAsset();
        }
        if (
            block.chainid == 1 || block.chainid == 8453 || block.chainid == 42161 || block.chainid == 10
                || block.chainid == 137 || block.chainid == 43114
        ) revert WrongAsset();
        vault = vault_;
        asset = IERC20(asset_);
        pool = IAaveV3Pool(pool_);
        aToken = IERC20(aToken_);
        emergencyAdmin = emergencyAdmin_;
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    /// @notice Nothing to tend. Reporter treats a false trigger as a no-op.
    function tendTrigger() external pure returns (bool, bytes memory) {
        return (false, "");
    }

    function tend() external pure {}

    /// @notice Pull `assets` from the vault and supply them to Aave.
    /// @return credited Recoverable assets Aave actually added. This can be
    /// one unit under `assets` when the liquidity index rounds down. The vault
    /// books this figure, not the requested amount.
    function deposit(uint256 assets, address receiver) external returns (uint256 credited) {
        if (shutdown) revert StrategyShutdown();
        if (msg.sender != vault || receiver != vault) revert OnlyVault();
        uint256 liveBefore = _fair() + asset.balanceOf(address(this));
        asset.safeTransferFrom(msg.sender, address(this), assets);
        asset.forceApprove(address(pool), assets);
        pool.supply(address(asset), assets, address(this), 0);
        asset.forceApprove(address(pool), 0);
        uint256 liveAfter = _fair() + asset.balanceOf(address(this));
        credited = liveAfter > liveBefore ? liveAfter - liveBefore : 0;
        if (credited > assets) credited = assets;
    }

    /// @notice Send up to `assets` USDC to `receiver`.
    /// @return paid USDC the receiver actually gained. Aave withdraw can return
    /// one unit under the request; the vault books this paid amount.
    function withdraw(uint256 assets, address receiver, address) external returns (uint256 paid) {
        if (msg.sender != vault) revert OnlyVault();
        uint256 before = asset.balanceOf(receiver);
        uint256 loose = asset.balanceOf(address(this));
        uint256 fromLoose = assets > loose ? loose : assets;
        if (fromLoose > 0) asset.safeTransfer(receiver, fromLoose);
        uint256 rest = assets - fromLoose;
        if (rest > 0) {
            uint256 book = aToken.balanceOf(address(this));
            if (rest > book) rest = book;
            if (rest > 0) pool.withdraw(address(asset), rest, receiver);
        }
        paid = asset.balanceOf(receiver) - before;
    }

    function shutdownStrategy() external {
        if (msg.sender != emergencyAdmin) revert NotEmergencyAdmin();
        shutdown = true;
    }

    /// @notice Pull Aave USDC onto this strategy. The vault's withdraw pays that balance out.
    /// Only the guardian module. A shutdown is not required, matching the module's call order.
    function emergencyWithdraw(uint256 amount) external {
        if (msg.sender != emergencyAdmin) revert NotEmergencyAdmin();
        uint256 book = aToken.balanceOf(address(this));
        if (amount > book) amount = book;
        if (amount == 0) return;
        pool.withdraw(address(asset), amount, address(this));
    }

    function estimatedAssets() external view returns (uint256) {
        return _fair() + asset.balanceOf(address(this));
    }

    function totalAssets() external view returns (uint256) {
        return _fair() + asset.balanceOf(address(this));
    }

    /// @dev Reporter emits these values in {Reporter.Reported}. The numbers are
    /// the change versus the vault's booked debt, not the whole live balance.
    /// Balances stay put. {TestnetVault.process_report} books the same delta.
    function report() external view returns (uint256 profit, uint256 loss) {
        uint256 live = _fair() + asset.balanceOf(address(this));
        uint256 booked = TestnetVault(vault).strategies(address(this)).current_debt;
        if (live >= booked) profit = live - booked;
        else loss = booked - live;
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
