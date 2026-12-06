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
/// `v1`, `v2`, and the shared `asset` are fixed in the constructor. `migrate`
/// and `quote` do not take vault addresses. A caller cannot pass a pair of
/// fake vaults and pull tokens that were sent to this contract.
///
/// The caller approves this contract for their v1 shares (the live vault is
/// OpenZeppelin `ERC20`, not `ERC20Permit`, so there is no permit entrypoint).
/// Shares are pulled, redeemed to this contract, and deposited into v2 for
/// the caller. `shares == type(uint256).max` means the caller's full balance.
///
/// Nothing is custodied. There is no owner, no admin, and no sweep. A call
/// reverts when it would leave this contract holding more of the asset or more
/// of either vault's shares than it held at the start, so a donation does not
/// brick later calls and is not taken by the call. It also reverts before the
/// redeem when v2 would not accept the previewed assets (cap, pause, stale
/// feed, or shutdown: `maxDeposit` is 0 or short). The redeem uses the 4-arg
/// form so `maxLossBps` bounds an Aave 1-wei shortfall, and the deposit uses
/// the assets actually received. `maxLossBps` is at most 100. `minSharesOut`
/// must be greater than 0.
///
/// Deployment and every call are allowed only on Base Sepolia (84532) and on
/// the local test chain (31337).
contract TestnetMigrator is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant SEPOLIA = 84532;
    uint256 internal constant LOCAL = 31337;
    /// @dev 100 bps is 1%. Enough for an Aave 1-wei rounding gap on a normal balance.
    uint256 internal constant MAX_LOSS_BPS = 100;

    /// @notice v1 vault. Fixed at construction.
    address public immutable v1;
    /// @notice v2 vault. Fixed at construction. Distinct from `v1`.
    address public immutable v2;
    /// @notice Asset shared by `v1` and `v2`. Fixed at construction.
    address public immutable asset;

    /// @notice `user` is the share holder and the account that receives the v2 shares.
    event Migrated(address indexed user, address indexed receiver, uint256 v1Shares, uint256 assets, uint256 v2Shares);

    error WrongChain(uint256 chainId);
    error BadVault();
    error AssetMismatch(address v1Asset, address v2Asset);
    error MaxLoss(uint256 bps);
    error MinShares();
    error ZeroShares();
    error InsufficientShares(uint256 have, uint256 want);
    /// @dev `room` is v2 `maxDeposit` for the caller. Checked before any pull or redeem.
    error DepositUnavailable(uint256 assets, uint256 room);
    error Slippage(uint256 sharesOut, uint256 minSharesOut);
    /// @dev Ending balances. Set when any of them is above the balance at the start of the call.
    error NotEmpty(uint256 usdc, uint256 v1Shares, uint256 v2Shares);
    error NoCustody();

    /// @param v1_ Live v1 vault. Nonzero, distinct from `v2_`, same asset.
    /// @param v2_ v2 vault that receives the deposit. Nonzero, distinct from `v1_`.
    constructor(address v1_, address v2_) {
        _onlySepoliaOrLocal();
        if (v1_ == address(0) || v2_ == address(0) || v1_ == v2_) revert BadVault();
        address v1Asset = IMigratableVault(v1_).asset();
        address v2Asset = IMigratableVault(v2_).asset();
        if (v1Asset == address(0) || v1Asset != v2Asset) revert AssetMismatch(v1Asset, v2Asset);
        v1 = v1_;
        v2 = v2_;
        asset = v1Asset;
    }

    /// @notice Reject ETH. This contract does not hold it.
    receive() external payable {
        revert NoCustody();
    }

    /// @notice Read-only preview of the share amount, the v1 asset value, and v2 room
    /// for `holder`. Reverts for the same reasons {migrate} would, before any token move.
    function quote(address holder, uint256 shares)
        external
        view
        returns (uint256 shareAmount, uint256 assets, uint256 room)
    {
        _onlySepoliaOrLocal();
        return _preview(holder, shares);
    }

    /// @param shares `type(uint256).max` redeems the caller's full v1 balance.
    /// @param maxLossBps Passed to v1 `redeem`. At most 100 (1%). A 1-wei Aave
    /// shortfall needs a non-zero bound; the assets deposited are what v1 paid.
    /// @param minSharesOut Reverts when this is 0 or when v2 mints fewer shares.
    function migrate(uint256 shares, uint256 maxLossBps, uint256 minSharesOut)
        external
        nonReentrant
        returns (uint256 assets, uint256 sharesOut)
    {
        _onlySepoliaOrLocal();
        if (maxLossBps > MAX_LOSS_BPS) revert MaxLoss(maxLossBps);
        if (minSharesOut == 0) revert MinShares();
        (uint256 shareAmount,,) = _preview(msg.sender, shares);

        uint256 usdcBefore = IERC20(asset).balanceOf(address(this));
        uint256 v1Before = IERC20(v1).balanceOf(address(this));
        uint256 v2Before = IERC20(v2).balanceOf(address(this));

        IERC20(v1).safeTransferFrom(msg.sender, address(this), shareAmount);
        // Redeem-all of the shares just pulled. Owner is this contract, so no
        // second allowance is required. `maxLossBps` covers an Aave 1-wei gap.
        assets = IMigratableVault(v1).redeem(shareAmount, address(this), address(this), maxLossBps);
        uint256 roomNow = IMigratableVault(v2).maxDeposit(msg.sender);
        if (assets == 0 || assets > roomNow) revert DepositUnavailable(assets, roomNow);

        IERC20(asset).forceApprove(v2, assets);
        sharesOut = IMigratableVault(v2).deposit(assets, msg.sender);
        IERC20(asset).forceApprove(v2, 0);
        if (sharesOut < minSharesOut) revert Slippage(sharesOut, minSharesOut);
        _assertNoIncrease(usdcBefore, v1Before, v2Before);
        emit Migrated(msg.sender, msg.sender, shareAmount, assets, sharesOut);
    }

    function _onlySepoliaOrLocal() internal view {
        if (block.chainid != SEPOLIA && block.chainid != LOCAL) revert WrongChain(block.chainid);
    }

    function _preview(address holder, uint256 shares)
        internal
        view
        returns (uint256 shareAmount, uint256 assets, uint256 room)
    {
        uint256 balance = IERC20(v1).balanceOf(holder);
        shareAmount = shares == type(uint256).max ? balance : shares;
        if (shareAmount == 0) revert ZeroShares();
        if (shareAmount > balance) revert InsufficientShares(balance, shareAmount);

        assets = IMigratableVault(v1).convertToAssets(shareAmount);
        room = IMigratableVault(v2).maxDeposit(holder);
        // Cap, pause, stale feed, and shutdown all surface as a short `maxDeposit`.
        // Revert here, before `transferFrom` and `redeem`, so a failed v2 deposit
        // cannot leave the asset in this contract.
        if (assets == 0 || assets > room) revert DepositUnavailable(assets, room);
    }

    /// @dev A donation that arrived before this call is left in place. The call
    /// itself must not add the asset or shares. Vault addresses are not arguments,
    /// so the donation cannot be pulled through a caller-supplied pair.
    function _assertNoIncrease(uint256 usdcBefore, uint256 v1Before, uint256 v2Before) internal view {
        uint256 usdc = IERC20(asset).balanceOf(address(this));
        uint256 v1Shares = IERC20(v1).balanceOf(address(this));
        uint256 v2Shares = IERC20(v2).balanceOf(address(this));
        if (usdc > usdcBefore || v1Shares > v1Before || v2Shares > v2Before) {
            revert NotEmpty(usdc, v1Shares, v2Shares);
        }
    }
}
