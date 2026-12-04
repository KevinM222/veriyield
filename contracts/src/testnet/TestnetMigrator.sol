// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice The deposit and redeem surface shared by the live v1 vault and a v2
/// {TestnetVault}. v1 was deployed from this same ERC20 (not ERC20Permit).
interface IMigratableVault {
    function asset() external view returns (address);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function maxDeposit(address receiver) external view returns (uint256);
    function redeem(uint256 shares, address receiver, address owner_, uint256 maxLoss) external returns (uint256 assets);
    function deposit(uint256 assets, address receiver) external returns (uint256 shares);
}

/// @title TestnetMigrator
/// @notice Moves one holder's v1 vault shares into a v2 vault on Base Sepolia.
///
/// The caller approves this contract for their v1 shares (the live vault is
/// OpenZeppelin `ERC20`, not `ERC20Permit`, so there is no permit entrypoint).
/// Shares are pulled, redeemed to this contract, and deposited into v2 for
/// `receiver`. `shares == type(uint256).max` means the caller's full balance.
///
/// Nothing is custodied. There is no owner, no admin, and no sweep. A call
/// that cannot finish with zero USDC and zero of either vault's shares reverts,
/// and so does a call made before the redeem when v2 would not accept the
/// previewed assets (cap, pause, stale feed, or shutdown: `maxDeposit` is 0
/// or short). The redeem uses the 4-arg form so `maxLossBps` bounds an Aave
/// 1-wei shortfall, and the deposit uses the assets actually received.
///
/// Chain 8453 reverts in the constructor and on every call.
contract TestnetMigrator is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant MAX_LOSS_BPS = 10_000;

    /// @notice `user` is the share holder. `receiver` gets the v2 shares.
    event Migrated(address indexed user, address indexed receiver, uint256 v1Shares, uint256 assets, uint256 v2Shares);

    error MainnetBlocked();
    error BadReceiver();
    error BadVault();
    error AssetMismatch(address v1Asset, address v2Asset);
    error MaxLoss(uint256 bps);
    error ZeroShares();
    error InsufficientShares(uint256 have, uint256 want);
    /// @dev `room` is v2 `maxDeposit(receiver)`. Checked before any pull or redeem.
    error DepositUnavailable(uint256 assets, uint256 room);
    error Slippage(uint256 sharesOut, uint256 minSharesOut);
    error NotEmpty(uint256 usdc, uint256 v1Shares, uint256 v2Shares);
    error NoCustody();

    constructor() {
        if (block.chainid == 8453) revert MainnetBlocked();
    }

    /// @notice Reject ETH. This contract does not hold it.
    receive() external payable {
        revert NoCustody();
    }

    /// @notice Read-only preview of the share amount, the v1 asset value, and v2 room.
    /// Reverts for the same reasons {migrate} would, before any token move.
    function quote(address v1Vault, address v2Vault, address holder, address receiver, uint256 shares)
        external
        view
        returns (uint256 shareAmount, uint256 assets, uint256 room)
    {
        if (block.chainid == 8453) revert MainnetBlocked();
        return _preview(v1Vault, v2Vault, holder, receiver, shares);
    }

    /// @param shares `type(uint256).max` redeems the caller's full v1 balance.
    /// @param maxLossBps Passed to v1 `redeem`. 10_000 is 100%. A 1-wei Aave
    /// shortfall needs a non-zero bound; the assets deposited are what v1 paid.
    /// @param minSharesOut Reverts when v2 mints fewer shares than this.
    function migrate(
        address v1Vault,
        address v2Vault,
        uint256 shares,
        uint256 maxLossBps,
        uint256 minSharesOut,
        address receiver
    ) external nonReentrant returns (uint256 assets, uint256 sharesOut) {
        if (block.chainid == 8453) revert MainnetBlocked();
        if (maxLossBps > MAX_LOSS_BPS) revert MaxLoss(maxLossBps);
        (uint256 shareAmount,,) = _preview(v1Vault, v2Vault, msg.sender, receiver, shares);

        address token = IMigratableVault(v1Vault).asset();
        IERC20(v1Vault).safeTransferFrom(msg.sender, address(this), shareAmount);
        // Redeem-all of the shares just pulled. Owner is this contract, so no
        // second allowance is required. `maxLossBps` covers an Aave 1-wei gap.
        assets = IMigratableVault(v1Vault).redeem(shareAmount, address(this), address(this), maxLossBps);
        uint256 roomNow = IMigratableVault(v2Vault).maxDeposit(receiver);
        if (assets == 0 || assets > roomNow) revert DepositUnavailable(assets, roomNow);

        IERC20(token).forceApprove(v2Vault, assets);
        sharesOut = IMigratableVault(v2Vault).deposit(assets, receiver);
        IERC20(token).forceApprove(v2Vault, 0);
        if (sharesOut < minSharesOut) revert Slippage(sharesOut, minSharesOut);
        _assertEmpty(token, v1Vault, v2Vault);
        emit Migrated(msg.sender, receiver, shareAmount, assets, sharesOut);
    }

    function _preview(address v1Vault, address v2Vault, address holder, address receiver, uint256 shares)
        internal
        view
        returns (uint256 shareAmount, uint256 assets, uint256 room)
    {
        if (receiver == address(0) || receiver == address(this)) revert BadReceiver();
        if (v1Vault == address(0) || v2Vault == address(0) || v1Vault == v2Vault) revert BadVault();
        address v1Asset = IMigratableVault(v1Vault).asset();
        address v2Asset = IMigratableVault(v2Vault).asset();
        if (v1Asset == address(0) || v1Asset != v2Asset) revert AssetMismatch(v1Asset, v2Asset);

        uint256 balance = IERC20(v1Vault).balanceOf(holder);
        shareAmount = shares == type(uint256).max ? balance : shares;
        if (shareAmount == 0) revert ZeroShares();
        if (shareAmount > balance) revert InsufficientShares(balance, shareAmount);

        assets = IMigratableVault(v1Vault).convertToAssets(shareAmount);
        room = IMigratableVault(v2Vault).maxDeposit(receiver);
        // Cap, pause, stale feed, and shutdown all surface as a short `maxDeposit`.
        // Revert here, before `transferFrom` and `redeem`, so a failed v2 deposit
        // cannot leave USDC in this contract.
        if (assets == 0 || assets > room) revert DepositUnavailable(assets, room);
    }

    function _assertEmpty(address token, address v1Vault, address v2Vault) internal view {
        uint256 usdc = IERC20(token).balanceOf(address(this));
        uint256 v1Shares = IERC20(v1Vault).balanceOf(address(this));
        uint256 v2Shares = IERC20(v2Vault).balanceOf(address(this));
        if (usdc != 0 || v1Shares != 0 || v2Shares != 0) revert NotEmpty(usdc, v1Shares, v2Shares);
    }
}
