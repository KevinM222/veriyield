// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseConstants} from "../libraries/BaseConstants.sol";
import {LensRead} from "./LensRead.sol";

/// @title VaultEdgeLens
/// @notice Read-only quotes for the vault edge cases in the audit notes.
///
/// {VaultLens} stays the dashboard snapshot. This sibling exists so those
/// snapshot signatures stay unchanged and both contracts stay under the
/// runtime size limit. There is no owner and no state-changing function.
/// A vault or guard that cannot be read returns `known = false` and zeros.
/// `known = false` means the lens could not determine the answer. It does
/// not mean the action is OK. Callers must treat `known = false` as unknown.
///
/// {quoteDeposit}, {quoteMint}, {quoteRedeem}, and {minDepositForNonZero}
/// follow `TestnetVault`'s `BadAmount` rules: a deposit or mint whose shares
/// convert back to 0 assets reverts, and a zero-value redeem is allowed only
/// as a full exit of the owner's balance. Deposit and mint quotes read
/// `maxDeposit(address(0))`, which assumes the deposit hook ignores the
/// receiver. With a receiver-dependent hook, quote with the real receiver.
/// {epochBudget} matches `AllocatorGuard.setTargetDebt` and leaves
/// {EPOCH_HEADROOM} units unused. `safeRemaining` is a snapshot at read
/// time, not a guarantee: another move or a `totalAssets` change in the
/// same epoch can shrink it, so re-read it right before calling `setTargetDebt`.
/// `epochBudget` and `safeRemaining` cover only the epoch move budget. Other
/// guard and vault checks still apply, including shutdown: on a shut-down
/// vault a debt increase reverts `Closed()` even when `safeRemaining > 0`,
/// while a decrease still works. That shutdown note describes this repo's
/// `TestnetVault`. The live v2 deployment
/// `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` runs older bytecode: an
/// increase within `safeRemaining` can succeed during shutdown, and a
/// decrease is still subject to the epoch budget and can revert
/// `EpochMoveExceeded`. "A decrease still works" holds only within the epoch budget.
contract VaultEdgeLens {
    /// @dev Units of epoch budget a manual `setTargetDebt` should leave unused.
    /// An allocate can book 1–2 units less than the amount sent, which shrinks
    /// `totalAssets` and can shrink the budget by a unit before the next call.
    uint256 public constant EPOCH_HEADROOM = 2;

    /// @dev Preview of `TestnetVault.deposit(assets, receiver)` for a non-zero receiver.
    /// `wouldRevert` is true when that call reverts `BadAmount` for the share-value
    /// rule, a zero amount, shutdown, or an amount above `maxDeposit`. Token
    /// balance and allowance are not part of this quote.
    struct DepositQuote {
        uint256 assets;
        uint256 shares;
        /// @dev `convertToAssets(shares)`. Zero means the minted shares would be worthless.
        uint256 assetsBack;
        uint256 maxDeposit;
        /// @dev False means the lens could not determine the answer. Not "the deposit is OK".
        bool known;
        bool wouldRevert;
        bool zeroShares;
        bool zeroValue;
        bool shutdown;
        bool overMax;
    }

    /// @dev Preview of `TestnetVault.mint(shares, receiver)` for a non-zero receiver.
    struct MintQuote {
        uint256 shares;
        /// @dev Assets pulled, rounded up, matching `TestnetVault.mint`.
        uint256 assets;
        uint256 assetsBack;
        uint256 maxDeposit;
        /// @dev False means the lens could not determine the answer. Not "the mint is OK".
        bool known;
        bool wouldRevert;
        bool zeroShares;
        bool zeroValue;
        bool shutdown;
        bool overMax;
    }

    /// @dev Preview of `TestnetVault.redeem(shares, receiver, owner)` for a non-zero receiver.
    /// A zero-value redeem is allowed only when `shares` equals the owner's full balance.
    struct RedeemQuote {
        uint256 shares;
        uint256 assets;
        uint256 ownerShares;
        /// @dev False means the lens could not determine the answer. Not "the redeem is OK".
        bool known;
        bool wouldRevert;
        bool zeroValue;
        bool fullExit;
        bool exceedsBalance;
    }

    /// @dev AllocatorGuard epoch budget from `totalAssets` at read time.
    struct EpochBudgetView {
        address vault;
        address guard;
        /// @dev False means the lens could not determine the answer. Not "the budget is unused".
        bool known;
        bool limitsKnown;
        uint256 totalAssets;
        uint256 epochMoveBps;
        uint256 budget;
        /// @dev Counter currently stored. Unchanged until the next allocation.
        uint256 movedThisEpoch;
        /// @dev Counter after the same 24h roll `setTargetDebt` applies.
        uint256 effectiveMoved;
        uint256 remaining;
        /// @dev Snapshot of `remaining` minus {EPOCH_HEADROOM}, or 0 when remaining is at most
        /// the headroom. Not a guarantee: re-read immediately before `setTargetDebt`.
        uint256 safeRemaining;
        uint256 headroom;
    }

    /// @notice Preview `deposit(assets, receiver)` against `TestnetVault`'s `BadAmount` rules.
    /// @dev Does not move tokens. `wouldRevert` matches a reverting deposit when the
    /// caller is funded, approved, and `receiver` is non-zero. `known = false` is
    /// unknown, not OK. Reads `maxDeposit(address(0))`, which assumes the hook
    /// ignores the receiver. With a receiver-dependent hook, quote the real receiver.
    function quoteDeposit(address vault, uint256 assets) external view returns (DepositQuote memory q) {
        q.assets = assets;
        (bool totalsOk, uint256 supply, uint256 total) = _totals(vault);
        (bool shutOk, bool down) = LensRead.boolOf(vault, abi.encodeWithSignature("isShutdown()"));
        (bool maxOk, uint256 maxIn) =
            LensRead.uint256Of(vault, abi.encodeWithSignature("maxDeposit(address)", address(0)));
        if (!totalsOk || !shutOk || !maxOk) return q;
        q.known = true;
        q.shutdown = down;
        q.maxDeposit = maxIn;
        (bool sharesOk, uint256 shares) = _convertToShares(assets, supply, total);
        if (!sharesOk) {
            q.wouldRevert = true;
            return q;
        }
        q.shares = shares;
        (bool backOk, uint256 assetsBack) = _convertToAssets(shares, supply, total);
        if (!backOk) {
            q.wouldRevert = true;
            return q;
        }
        q.assetsBack = assetsBack;
        q.zeroShares = shares == 0;
        q.zeroValue = assetsBack == 0;
        q.overMax = assets > maxIn;
        q.wouldRevert = assets == 0 || q.zeroShares || q.zeroValue || q.shutdown || q.overMax;
    }

    /// @notice Preview `mint(shares, receiver)` against `TestnetVault`'s `BadAmount` rules.
    /// @dev `known = false` is unknown, not OK. Reads `maxDeposit(address(0))`, which
    /// assumes the hook ignores the receiver. With a receiver-dependent hook, quote
    /// the real receiver.
    function quoteMint(address vault, uint256 shares) external view returns (MintQuote memory q) {
        q.shares = shares;
        (bool totalsOk, uint256 supply, uint256 total) = _totals(vault);
        (bool shutOk, bool down) = LensRead.boolOf(vault, abi.encodeWithSignature("isShutdown()"));
        (bool maxOk, uint256 maxIn) =
            LensRead.uint256Of(vault, abi.encodeWithSignature("maxDeposit(address)", address(0)));
        if (!totalsOk || !shutOk || !maxOk) return q;
        q.known = true;
        q.shutdown = down;
        q.maxDeposit = maxIn;
        (bool assetsOk, uint256 assets) = _convertToAssetsUp(shares, supply, total);
        if (!assetsOk) {
            q.wouldRevert = true;
            return q;
        }
        q.assets = assets;
        (bool backOk, uint256 assetsBack) = _convertToAssets(shares, supply, total);
        if (!backOk) {
            q.wouldRevert = true;
            return q;
        }
        q.assetsBack = assetsBack;
        q.zeroShares = shares == 0;
        q.zeroValue = assetsBack == 0;
        q.overMax = assets > maxIn;
        q.wouldRevert = shares == 0 || assets == 0 || q.zeroValue || q.shutdown || q.overMax;
    }

    /// @notice Preview `redeem(shares, receiver, owner)` against `TestnetVault`'s `BadAmount` rules.
    /// @dev A partial redeem worth 0 assets reverts. A full-balance zero-value redeem is allowed.
    /// Idle and strategy liquidity are not part of this quote; the default redeem max-loss is 100%.
    /// `known = false` is unknown, not OK.
    function quoteRedeem(address vault, address owner, uint256 shares) external view returns (RedeemQuote memory q) {
        q.shares = shares;
        (bool totalsOk, uint256 supply, uint256 total) = _totals(vault);
        (bool balOk, uint256 ownerShares) =
            LensRead.uint256Of(vault, abi.encodeWithSignature("balanceOf(address)", owner));
        if (!totalsOk || !balOk) return q;
        q.known = true;
        q.ownerShares = ownerShares;
        q.exceedsBalance = shares > ownerShares;
        q.fullExit = shares != 0 && shares == ownerShares;
        (bool assetsOk, uint256 assets) = _convertToAssets(shares, supply, total);
        if (!assetsOk) {
            q.wouldRevert = true;
            return q;
        }
        q.assets = assets;
        q.zeroValue = assets == 0;
        if (shares == 0 || q.exceedsBalance) {
            q.wouldRevert = true;
            return q;
        }
        if (q.zeroValue) q.wouldRevert = !q.fullExit;
    }

    /// @notice Smallest `assets` whose minted shares convert back to at least 1 asset.
    /// @dev 0 when the vault cannot be read, or when `totalAssets` is 0 and supply is not
    /// (every deposit is worthless). Does not apply shutdown or `maxDeposit`.
    function minDepositForNonZero(address vault) external view returns (uint256 minAssets) {
        (bool totalsOk, uint256 supply, uint256 total) = _totals(vault);
        if (!totalsOk) return 0;
        if (supply != 0 && total == 0) return 0;
        if (_depositMintsValue(1, supply, total)) return 1;

        uint256 hi = 1;
        while (!_depositMintsValue(hi, supply, total)) {
            if (hi > type(uint256).max / 2) return 0;
            hi *= 2;
        }
        uint256 lo = hi / 2 + 1;
        while (lo < hi) {
            uint256 mid = lo + (hi - lo) / 2;
            if (_depositMintsValue(mid, supply, total)) hi = mid;
            else lo = mid + 1;
        }
        return lo;
    }

    /// @notice Epoch budget for the guard pinned on `vault`'s role manager.
    /// @dev `known = false` is unknown, not OK. `safeRemaining` is a snapshot at read
    /// time, not a guarantee. Another move or a `totalAssets` change in the same
    /// epoch can shrink it. Re-read it right before calling `setTargetDebt`.
    /// This view covers only the epoch move budget. Other guard and vault checks
    /// still apply, including shutdown: on a shut-down vault a debt increase
    /// reverts `Closed()` even when `safeRemaining > 0`, while a decrease still works.
    /// That note describes this repo's `TestnetVault`. Live v2
    /// `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` runs older bytecode, where an
    /// increase within `safeRemaining` can succeed during shutdown and a decrease
    /// can still revert `EpochMoveExceeded`.
    function epochBudget(address vault) external view returns (EpochBudgetView memory e) {
        e.vault = vault;
        e.headroom = EPOCH_HEADROOM;
        (bool rmOk, address rm) = LensRead.addressOf(vault, abi.encodeWithSignature("role_manager()"));
        if (!rmOk) return e;
        (bool boundOk, address bound) = LensRead.addressOf(rm, abi.encodeWithSignature("vault()"));
        if (!boundOk || bound != vault) return e;
        (bool gOk, address guard) = LensRead.addressOf(rm, abi.encodeWithSignature("ALLOCATOR_GUARD()"));
        if (!gOk) return e;
        return _epochBudget(vault, guard);
    }

    /// @notice Epoch budget for an explicit guard. `known` is false unless `guard.VAULT()` is `vault`.
    /// @dev `known = false` is unknown, not OK. `safeRemaining` is a snapshot at read
    /// time, not a guarantee. Re-read it right before calling `setTargetDebt`.
    /// This view covers only the epoch move budget. Other guard and vault checks
    /// still apply, including shutdown: on a shut-down vault a debt increase
    /// reverts `Closed()` even when `safeRemaining > 0`, while a decrease still works.
    /// That note describes this repo's `TestnetVault`. Live v2
    /// `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` runs older bytecode, where an
    /// increase within `safeRemaining` can succeed during shutdown and a decrease
    /// can still revert `EpochMoveExceeded`.
    function epochBudget(address vault, address guard) external view returns (EpochBudgetView memory e) {
        return _epochBudget(vault, guard);
    }

    function _totals(address vault) internal view returns (bool ok, uint256 supply, uint256 total) {
        (bool supplyOk, uint256 supply_) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalSupply()"));
        (bool totalOk, uint256 total_) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalAssets()"));
        return (supplyOk && totalOk, supply_, total_);
    }

    /// @dev Same rounding as `TestnetVault.convertToShares`. Overflow is a failed quote.
    function _convertToShares(uint256 assets, uint256 supply, uint256 total)
        internal
        pure
        returns (bool ok, uint256 shares)
    {
        if (supply == 0 || total == 0) return (true, assets);
        if (assets != 0 && supply > type(uint256).max / assets) return (false, 0);
        return (true, assets * supply / total);
    }

    /// @dev Same rounding as `TestnetVault.convertToAssets`. Overflow is a failed quote.
    function _convertToAssets(uint256 shares, uint256 supply, uint256 total)
        internal
        pure
        returns (bool ok, uint256 assets)
    {
        if (supply == 0) return (true, shares);
        if (shares != 0 && total > type(uint256).max / shares) return (false, 0);
        return (true, shares * total / supply);
    }

    /// @dev Same rounding as `TestnetVault.mint`. Overflow is a failed quote.
    function _convertToAssetsUp(uint256 shares, uint256 supply, uint256 total)
        internal
        pure
        returns (bool ok, uint256 assets)
    {
        if (supply == 0) return (true, shares);
        if (shares != 0 && total > type(uint256).max / shares) return (false, 0);
        uint256 prod = shares * total;
        if (prod > type(uint256).max - (supply - 1)) return (false, 0);
        return (true, (prod + supply - 1) / supply);
    }

    function _depositMintsValue(uint256 assets, uint256 supply, uint256 total) internal pure returns (bool) {
        if (assets == 0) return false;
        (bool sharesOk, uint256 shares) = _convertToShares(assets, supply, total);
        if (!sharesOk || shares == 0) return false;
        (bool backOk, uint256 assetsBack) = _convertToAssets(shares, supply, total);
        return backOk && assetsBack > 0;
    }

    function _mulBps(uint256 amount, uint256 bps) internal pure returns (bool ok, uint256 value) {
        if (bps > BaseConstants.BPS) return (false, 0);
        if (amount > type(uint256).max / BaseConstants.BPS) return (false, 0);
        return (true, amount * bps / BaseConstants.BPS);
    }

    function _epochBudget(address vault, address guard) internal view returns (EpochBudgetView memory e) {
        e.vault = vault;
        e.guard = guard;
        e.headroom = EPOCH_HEADROOM;
        (bool vOk, address bound) = LensRead.addressOf(guard, abi.encodeWithSignature("VAULT()"));
        if (!vOk || bound != vault) return e;
        (bool assetsOk, uint256 assets) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalAssets()"));
        (bool eOk, uint256 epochStart) = LensRead.uint256Of(guard, abi.encodeWithSignature("epochStart()"));
        (bool mOk, uint256 moved) = LensRead.uint256Of(guard, abi.encodeWithSignature("movedThisEpoch()"));
        (bool bOk, uint256 bps) = LensRead.uint256Of(guard, abi.encodeWithSignature("epochMoveBps()"));
        if (!assetsOk || !eOk || !mOk || !bOk) return e;

        e.known = true;
        e.totalAssets = assets;
        e.epochMoveBps = bps;
        e.movedThisEpoch = moved;
        e.effectiveMoved = moved;
        if (
            epochStart <= type(uint256).max - BaseConstants.EPOCH && block.timestamp >= epochStart + BaseConstants.EPOCH
        ) {
            e.effectiveMoved = 0;
        }

        (bool budOk, uint256 budget) = _mulBps(assets, bps);
        e.limitsKnown = budOk;
        if (!budOk) return e;
        e.budget = budget;
        if (budget > e.effectiveMoved) e.remaining = budget - e.effectiveMoved;
        if (e.remaining > EPOCH_HEADROOM) e.safeRemaining = e.remaining - EPOCH_HEADROOM;
    }
}
