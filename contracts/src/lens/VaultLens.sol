// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseConstants} from "../libraries/BaseConstants.sol";
import {ApyMath} from "./ApyMath.sol";
import {LensRead} from "./LensRead.sol";
import {CheckpointConfig, PpsCheckpoint} from "./PpsCheckpoint.sol";

/// @title VaultLens
/// @notice Read-only view of a VeriYield vault for the dashboard.
///
/// There is no owner and no state-changing function. Every external call is
/// gas-capped. A reverting feed, hook, strategy, guard, or vault field becomes
/// a false flag and a zero, and {snapshot} still returns.
///
/// Realized APY comes from {PpsCheckpoint}, not from Yearn's profit-unlock
/// rate. The live Base Sepolia vault is {TestnetVault}: it books a report into
/// the share price immediately and does not implement `profitUnlockingRate`.
/// On a Yearn VaultV3 the unlock rate is only the profit already reported and
/// still vesting, in shares per second. It is zero between reports while Aave
/// is accruing, and it ignores a loss that has already changed the share
/// price. A checkpoint of `pricePerShare()` is the same observation on both
/// vaults. Until two points exist and the window is at least
/// {PpsCheckpoint.MIN_SPACING}, {apy} returns 0 and `sufficient = false`.
/// It never fills in a preview rate.
///
/// The $50,000 launch cap is {LAUNCH_CAP}. The deposit hook on Base Sepolia
/// is configured with a larger cap; that number is `depositLimit`.
/// `maxDeposit(address(0))` is the amount the vault would accept right now.
contract VaultLens {
    uint8 public constant REASON_OK = 0;
    uint8 public constant REASON_PAUSED = 1;
    uint8 public constant REASON_CAP = 2;
    uint8 public constant REASON_STALE = 3;
    uint8 public constant REASON_SHUTDOWN = 4;
    uint8 public constant REASON_DEPEG = 5;
    uint8 public constant REASON_SEQUENCER = 6;
    uint8 public constant REASON_ORACLE = 7;
    /// @dev The vault could not be read, or a required field was missing.
    uint8 public constant REASON_UNAVAILABLE = 8;

    uint8 public constant APY_NONE = 0;
    uint8 public constant APY_CHECKPOINT = 1;

    /// @dev Mainnet launch deposit cap from {BaseConstants.DEPOSIT_CAP}. 6 decimals.
    uint256 public constant LAUNCH_CAP = 50_000 * 1e6;

    /// @notice Checkpoint series this lens reads. Fixed. May be the zero address.
    PpsCheckpoint public immutable checkpoints;

    struct StrategyRow {
        address strategy;
        bool ok;
        uint256 activation;
        uint256 lastReport;
        uint256 currentDebt;
        uint256 maxDebt;
        uint256 lastMove;
        uint256 cooldownRemaining;
    }

    struct Feed {
        address feed;
        /// @dev A round was decoded and `updatedAt` is in the past. Not a freshness or peg check.
        bool ok;
        int256 answer;
        uint8 decimals;
        uint80 roundId;
        uint80 answeredInRound;
        uint256 updatedAt;
        uint256 age;
        uint256 staleLimit;
        bool isStale;
    }

    struct Guard {
        address guard;
        bool ok;
        /// @dev False when the epoch budget cannot be computed without overflowing.
        bool limitsKnown;
        uint256 epochStart;
        /// @dev `epochStart` after the same virtual roll {AllocatorGuard} applies on the next move.
        uint256 epochStartEffective;
        /// @dev Counter currently stored. It stays put until the next allocation.
        uint256 movedThisEpoch;
        /// @dev `movedThisEpoch` after that virtual roll. Zero once the 24h epoch has elapsed.
        uint256 effectiveMoved;
        uint256 epochBudget;
        uint256 epochRemaining;
        uint256 epochMoveBps;
        uint256 cooldown;
        uint256 minIdleBps;
        /// @dev First strategy in {Snapshot.strategies}. Zero when the vault has none.
        uint256 primaryLastMove;
        /// @dev Remaining cooldown for that first strategy. Zero when it has never moved.
        uint256 cooldownRemaining;
    }

    struct Snapshot {
        address vault;
        bool vaultOk;
        address asset;
        uint256 totalAssets;
        uint256 totalSupply;
        /// @dev Vault scale. For this USDC vault, 1e6 is one asset token per share.
        uint256 pricePerShare;
        uint8 decimals;
        /// @dev Hook `cap()` when the hook is bound to this vault, otherwise the vault `deposit_limit()`.
        uint256 depositLimit;
        bool depositLimitKnown;
        uint256 depositLimitRemaining;
        /// @dev `maxDeposit(address(0))`.
        uint256 maxDeposit;
        bool maxDepositKnown;
        uint256 launchCap;
        /// @dev Zero when `totalAssets` is unknown or already at {LAUNCH_CAP}. Check `vaultOk`.
        uint256 launchRemaining;
        uint256 idle;
        uint256 deployed;
        bool balancesKnown;
        bool balancesMatch;
        uint256 vaultMinimumIdle;
        bool vaultMinimumKnown;
        uint256 guardIdleFloor;
        uint256 bindingIdleFloor;
        bool idleFloorKnown;
        bool aboveIdleFloor;
        StrategyRow[] strategies;
        bool strategiesKnown;
        /// @dev Newest report timestamp found on a strategy or the {Reporter}. Zero when unknown.
        uint256 lastReport;
        bool lastReportKnown;
        address reporter;
        bool reporterOk;
        /// @dev True only when the vault implements the Yearn unlock getters. Not an APY.
        bool unlockKnown;
        uint256 profitUnlockingRate;
        uint256 fullProfitUnlockDate;
        uint256 profitMaxUnlockTime;
        bool shutdown;
        bool shutdownKnown;
        address hook;
        bool hookOk;
        bool launchUnpaused;
        uint256 pausedUntil;
        bool sequencerOk;
        Feed feed;
        bool depositAvailable;
        uint8 depositReason;
        Guard guard;
    }

    struct ApyView {
        /// @dev Signed wad, 1e18 = 100% per year. Ignore unless `sufficient` is true.
        int256 apyWad;
        /// @dev False means "no rate", including a zero `apyWad`. True and zero means the price was flat.
        bool sufficient;
        /// @dev {APY_NONE} or {APY_CHECKPOINT}.
        uint8 method;
        uint256 points;
        uint256 ppsThen;
        uint256 ppsNow;
        uint256 startedAt;
        uint256 endedAt;
        uint256 elapsed;
        uint8 ppsDecimals;
    }

    struct UserView {
        uint256 shares;
        uint256 assets;
        uint256 maxWithdraw;
        uint256 maxRedeem;
        bool sharesKnown;
        bool assetsKnown;
        bool positionOk;
        address migrator;
        bool migrationRequested;
        /// @dev The migrator's pinned v1 vault is the vault passed to {userView}.
        bool migrationMatches;
        /// @dev A full-balance migration would pass {TestnetMigrator.quote}. No tokens move.
        bool migrationPossible;
        uint256 migrateShares;
        uint256 migrateAssets;
        uint256 migrateRoom;
        address v2;
    }

    constructor(address checkpoints_) {
        checkpoints = PpsCheckpoint(checkpoints_);
    }

    /// @notice One read of the vault, its hook, its feed, and the guard and reporter
    /// pinned on its role manager. `vault` with no code returns zeros and
    /// {REASON_UNAVAILABLE}.
    function snapshot(address vault) external view returns (Snapshot memory s) {
        s.vault = vault;
        s.launchCap = LAUNCH_CAP;
        s.feed.staleLimit = BaseConstants.STALENESS;
        if (vault.code.length == 0) {
            s.depositReason = REASON_UNAVAILABLE;
            return s;
        }
        _fillTotals(vault, s);
        _fillBalances(vault, s);
        _fillPositionLimits(vault, s);
        _fillHook(vault, s);
        _fillStrategies(vault, s);
        _fillAccess(vault, s);
        _fillCooldown(s);
        _fillFloor(s);
        _classify(s);
    }

    /// @notice Realized simple APY from the checkpoint window.
    /// @dev 0 and `sufficient = false` when the checkpoint is missing, has fewer
    /// than two points, is shorter than {PpsCheckpoint.MIN_SPACING}, or the
    /// annualization does not fit. Profit-unlock fields are not an input.
    function apy(address vault) external view returns (ApyView memory a) {
        if (address(checkpoints) == address(0) || vault == address(0)) return a;
        (bool ok, uint256 count, uint256 ppsThen, uint256 ppsNow, uint256 startedAt, uint256 endedAt, uint8 dec) =
            LensRead.windowOf(address(checkpoints), vault);
        if (!ok) return a;
        a.points = count;
        a.ppsThen = ppsThen;
        a.ppsNow = ppsNow;
        a.startedAt = startedAt;
        a.endedAt = endedAt;
        a.ppsDecimals = dec;
        if (count < 2 || endedAt <= startedAt) return a;
        uint256 elapsed = endedAt - startedAt;
        a.elapsed = elapsed;
        if (elapsed < CheckpointConfig.MIN_SPACING) return a;
        (int256 wad, bool sufficient) = ApyMath.realized(ppsThen, ppsNow, elapsed);
        if (!sufficient) return a;
        a.apyWad = wad;
        a.sufficient = true;
        a.method = APY_CHECKPOINT;
    }

    /// @notice Same annualization {apy} uses. Exposed so the bound can be tested without a vault.
    function quoteApy(uint256 ppsThen, uint256 ppsNow, uint256 elapsed)
        external
        pure
        returns (int256 apyWad, bool sufficient)
    {
        return ApyMath.realized(ppsThen, ppsNow, elapsed);
    }

    /// @notice Position only. No migration preview.
    function userView(address vault, address user) external view returns (UserView memory u) {
        u = _position(vault, user);
    }

    /// @notice Position, plus a v1 to v2 preview when `migrator` is non-zero.
    /// @dev A migrator whose pinned v1 is a different vault sets `migrationMatches`
    /// false and does not invent a preview. {TestnetMigrator.quote} reverts on
    /// an empty balance or a short v2 cap; this view still returns the numbers
    /// and sets `migrationPossible` false.
    function userView(address vault, address user, address migrator) external view returns (UserView memory u) {
        u = _position(vault, user);
        if (migrator == address(0)) return u;
        u.migrator = migrator;
        u.migrationRequested = true;
        _fillMigration(vault, user, migrator, u);
    }

    function _position(address vault, address user) internal view returns (UserView memory u) {
        (bool shOk, uint256 shares) = LensRead.uint256Of(vault, abi.encodeWithSignature("balanceOf(address)", user));
        u.sharesKnown = shOk;
        if (shOk) u.shares = shares;
        if (shOk) {
            (bool asOk, uint256 assets) =
                LensRead.uint256Of(vault, abi.encodeWithSignature("convertToAssets(uint256)", shares));
            u.assetsKnown = asOk;
            if (asOk) u.assets = assets;
        }
        (bool wOk, uint256 maxW) = LensRead.uint256Of(vault, abi.encodeWithSignature("maxWithdraw(address)", user));
        (bool rOk, uint256 maxR) = LensRead.uint256Of(vault, abi.encodeWithSignature("maxRedeem(address)", user));
        if (wOk) u.maxWithdraw = maxW;
        if (rOk) u.maxRedeem = maxR;
        u.positionOk = u.sharesKnown && u.assetsKnown && wOk && rOk;
    }

    function _fillMigration(address vault, address user, address migrator, UserView memory u) internal view {
        (bool v1Ok, address v1) = LensRead.addressOf(migrator, abi.encodeWithSignature("v1()"));
        (bool v2Ok, address v2) = LensRead.addressOf(migrator, abi.encodeWithSignature("v2()"));
        if (!v1Ok || !v2Ok || v1 != vault) return;
        u.migrationMatches = true;
        u.v2 = v2;
        u.migrateShares = u.shares;
        u.migrateAssets = u.assets;
        (bool roomOk, uint256 room) = LensRead.uint256Of(v2, abi.encodeWithSignature("maxDeposit(address)", user));
        if (roomOk) u.migrateRoom = room;
        (bool v2AssetOk, address v2Asset) = LensRead.addressOf(v2, abi.encodeWithSignature("asset()"));
        (bool v1AssetOk, address v1Asset) = LensRead.addressOf(vault, abi.encodeWithSignature("asset()"));
        bool sameAsset = v2AssetOk && v1AssetOk && v2Asset == v1Asset && v1Asset != address(0);
        u.migrationPossible = u.sharesKnown && u.assetsKnown && sameAsset && roomOk && u.shares > 0 && u.assets > 0
            && u.assets <= room;
    }

    function _fillTotals(address vault, Snapshot memory s) internal view {
        (bool assetOk, address asset_) = LensRead.addressOf(vault, abi.encodeWithSignature("asset()"));
        if (assetOk) s.asset = asset_;
        (bool assetsOk, uint256 assets) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalAssets()"));
        (bool supplyOk, uint256 supply) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalSupply()"));
        if (assetsOk) s.totalAssets = assets;
        if (supplyOk) s.totalSupply = supply;
        _fillPrice(vault, s, assetsOk && supplyOk);
    }

    function _fillPrice(address vault, Snapshot memory s, bool totalsOk) internal view {
        (bool ppsOk, uint256 pps) = LensRead.uint256Of(vault, abi.encodeWithSignature("pricePerShare()"));
        (bool decOk, uint8 dec) = LensRead.uint8Of(vault, abi.encodeWithSignature("decimals()"));
        if (ppsOk) s.pricePerShare = pps;
        if (decOk) s.decimals = dec;
        s.vaultOk = totalsOk && ppsOk && decOk;
        if (s.vaultOk && s.totalAssets < LAUNCH_CAP) s.launchRemaining = LAUNCH_CAP - s.totalAssets;
    }

    function _fillBalances(address vault, Snapshot memory s) internal view {
        (bool idleOk, uint256 idle) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalIdle()"));
        (bool debtOk, uint256 debt) = LensRead.uint256Of(vault, abi.encodeWithSignature("totalDebt()"));
        if (idleOk) s.idle = idle;
        if (debtOk) s.deployed = debt;
        s.balancesKnown = idleOk && debtOk && s.vaultOk;
        if (s.balancesKnown && s.idle <= type(uint256).max - s.deployed) {
            s.balancesMatch = s.idle + s.deployed == s.totalAssets;
        }
        (bool minOk, uint256 minimum) = LensRead.uint256Of(vault, abi.encodeWithSignature("minimum_total_idle()"));
        s.vaultMinimumKnown = minOk;
        if (minOk) s.vaultMinimumIdle = minimum;
    }

    function _fillPositionLimits(address vault, Snapshot memory s) internal view {
        (bool maxOk, uint256 maxIn) =
            LensRead.uint256Of(vault, abi.encodeWithSignature("maxDeposit(address)", address(0)));
        s.maxDepositKnown = maxOk;
        if (maxOk) s.maxDeposit = maxIn;
        (bool shutOk, bool down) = LensRead.boolOf(vault, abi.encodeWithSignature("isShutdown()"));
        s.shutdownKnown = shutOk;
        s.shutdown = shutOk && down;
    }

    function _fillHook(address vault, Snapshot memory s) internal view {
        (bool hOk, address hook) = LensRead.addressOf(vault, abi.encodeWithSignature("deposit_hook()"));
        if (!hOk || hook == address(0)) {
            _fillVaultDepositLimit(vault, s);
            return;
        }
        (bool boundOk, address bound) = LensRead.addressOf(hook, abi.encodeWithSignature("VAULT()"));
        if (!boundOk || bound != vault) {
            _fillVaultDepositLimit(vault, s);
            return;
        }
        s.hook = hook;
        _fillFeed(hook, s);
        s.sequencerOk = _sequencerOk(hook);

        (bool capOk, uint256 cap) = LensRead.uint256Of(hook, abi.encodeWithSignature("cap()"));
        if (capOk) _setDepositLimit(s, cap);
        else _fillVaultDepositLimit(vault, s);

        (bool unpauseOk, bool unpaused) = LensRead.boolOf(hook, abi.encodeWithSignature("launchUnpaused()"));
        (bool untilOk, uint256 until) = LensRead.uint256Of(hook, abi.encodeWithSignature("pausedUntil()"));
        if (!unpauseOk || !untilOk) return;
        s.launchUnpaused = unpaused;
        s.pausedUntil = until;
        s.hookOk = true;
    }

    function _fillVaultDepositLimit(address vault, Snapshot memory s) internal view {
        (bool ok, uint256 limit_) = LensRead.uint256Of(vault, abi.encodeWithSignature("deposit_limit()"));
        if (ok) _setDepositLimit(s, limit_);
    }

    function _setDepositLimit(Snapshot memory s, uint256 cap) internal pure {
        s.depositLimit = cap;
        s.depositLimitKnown = true;
        if (s.vaultOk && cap > s.totalAssets) s.depositLimitRemaining = cap - s.totalAssets;
    }

    function _fillFeed(address hook, Snapshot memory s) internal view {
        s.feed.staleLimit = BaseConstants.STALENESS;
        (bool fOk, address feed) = LensRead.addressOf(hook, abi.encodeWithSignature("priceFeed()"));
        if (!fOk || feed == address(0)) return;
        s.feed.feed = feed;
        (bool decOk, uint8 dec) = LensRead.uint8Of(feed, abi.encodeWithSignature("decimals()"));
        if (decOk) s.feed.decimals = dec;
        (bool rOk, uint80 roundId, int256 answer,, uint256 updatedAt, uint80 answeredInRound) = LensRead.roundOf(feed);
        if (!rOk) return;
        s.feed.roundId = roundId;
        s.feed.answer = answer;
        s.feed.answeredInRound = answeredInRound;
        s.feed.updatedAt = updatedAt;
        if (updatedAt == 0 || updatedAt > block.timestamp) return;
        s.feed.age = block.timestamp - updatedAt;
        s.feed.isStale = s.feed.age > s.feed.staleLimit;
        s.feed.ok = true;
    }

    function _sequencerOk(address hook) internal view returns (bool) {
        (bool sOk, address seq) = LensRead.addressOf(hook, abi.encodeWithSignature("sequencerFeed()"));
        if (!sOk || seq == address(0)) return false;
        (bool rOk,, int256 answer, uint256 startedAt, uint256 updatedAt,) = LensRead.roundOf(seq);
        if (!rOk || answer != 0 || startedAt == 0) return false;
        if (updatedAt == 0 || updatedAt > block.timestamp || block.timestamp < startedAt) return false;
        return block.timestamp - startedAt > BaseConstants.SEQUENCER_GRACE;
    }

    function _fillStrategies(address vault, Snapshot memory s) internal view {
        address[] memory list = _strategyList(vault, s);
        uint256 n = list.length;
        s.strategies = new StrategyRow[](n);
        for (uint256 i; i < n; i++) {
            StrategyRow memory row;
            row.strategy = list[i];
            (bool ok, uint256 activation, uint256 reported, uint256 currentDebt, uint256 maxDebt) =
                LensRead.strategyOf(vault, list[i]);
            row.ok = ok;
            if (ok) {
                row.activation = activation;
                row.lastReport = reported;
                row.currentDebt = currentDebt;
                row.maxDebt = maxDebt;
                if (!s.lastReportKnown || reported > s.lastReport) {
                    s.lastReport = reported;
                    s.lastReportKnown = true;
                }
            }
            s.strategies[i] = row;
        }
    }

    function _strategyList(address vault, Snapshot memory s) internal view returns (address[] memory list) {
        (bool qOk, address[] memory queue) = LensRead.queueOf(vault);
        if (qOk && queue.length > 0) {
            s.strategiesKnown = true;
            return queue;
        }
        (bool sOk, address strat) = LensRead.addressOf(vault, abi.encodeWithSignature("strategy()"));
        if (sOk && strat != address(0)) {
            s.strategiesKnown = true;
            list = new address[](1);
            list[0] = strat;
            return list;
        }
        if (qOk) s.strategiesKnown = true;
        return new address[](0);
    }

    function _fillAccess(address vault, Snapshot memory s) internal view {
        _fillUnlock(vault, s);
        (bool rmOk, address rm) = LensRead.addressOf(vault, abi.encodeWithSignature("role_manager()"));
        if (!rmOk) return;
        (bool boundOk, address bound) = LensRead.addressOf(rm, abi.encodeWithSignature("vault()"));
        if (!boundOk || bound != vault) return;
        (bool gOk, address guard) = LensRead.addressOf(rm, abi.encodeWithSignature("ALLOCATOR_GUARD()"));
        if (gOk) _fillGuard(vault, guard, s);
        (bool rOk, address reporter) = LensRead.addressOf(rm, abi.encodeWithSignature("REPORTER()"));
        if (rOk) _fillReporter(vault, reporter, s);
    }

    function _fillUnlock(address vault, Snapshot memory s) internal view {
        (bool rateOk, uint256 rate) = LensRead.uint256Of(vault, abi.encodeWithSignature("profitUnlockingRate()"));
        (bool dateOk, uint256 until) = LensRead.uint256Of(vault, abi.encodeWithSignature("fullProfitUnlockDate()"));
        (bool maxOk, uint256 maxT) = LensRead.uint256Of(vault, abi.encodeWithSignature("profitMaxUnlockTime()"));
        if (!rateOk || !dateOk || !maxOk) return;
        s.unlockKnown = true;
        s.profitUnlockingRate = rate;
        s.fullProfitUnlockDate = until;
        s.profitMaxUnlockTime = maxT;
    }

    function _fillGuard(address vault, address guard, Snapshot memory s) internal view {
        (bool vOk, address bound) = LensRead.addressOf(guard, abi.encodeWithSignature("VAULT()"));
        if (!vOk || bound != vault) return;
        (bool eOk, uint256 epochStart) = LensRead.uint256Of(guard, abi.encodeWithSignature("epochStart()"));
        (bool mOk, uint256 moved) = LensRead.uint256Of(guard, abi.encodeWithSignature("movedThisEpoch()"));
        (bool bOk, uint256 bps) = LensRead.uint256Of(guard, abi.encodeWithSignature("epochMoveBps()"));
        (bool cOk, uint256 cooldown) = LensRead.uint256Of(guard, abi.encodeWithSignature("cooldown()"));
        (bool iOk, uint256 idleBps) = LensRead.uint256Of(guard, abi.encodeWithSignature("minIdleBps()"));
        if (!eOk || !mOk || !bOk || !cOk || !iOk) return;

        s.guard.guard = guard;
        s.guard.ok = true;
        s.guard.epochStart = epochStart;
        s.guard.movedThisEpoch = moved;
        s.guard.epochMoveBps = bps;
        s.guard.cooldown = cooldown;
        s.guard.minIdleBps = idleBps;
        s.guard.epochStartEffective = epochStart;
        s.guard.effectiveMoved = moved;
        if (epochStart <= type(uint256).max - BaseConstants.EPOCH && block.timestamp >= epochStart + BaseConstants.EPOCH)
        {
            uint256 steps = (block.timestamp - epochStart) / BaseConstants.EPOCH;
            s.guard.epochStartEffective = epochStart + steps * BaseConstants.EPOCH;
            s.guard.effectiveMoved = 0;
        }

        if (!s.vaultOk) return;
        (bool budOk, uint256 budget) = _mulBps(s.totalAssets, bps);
        s.guard.limitsKnown = budOk;
        if (!budOk) return;
        s.guard.epochBudget = budget;
        if (budget > s.guard.effectiveMoved) s.guard.epochRemaining = budget - s.guard.effectiveMoved;
    }

    function _fillReporter(address vault, address reporter, Snapshot memory s) internal view {
        (bool vOk, address bound) = LensRead.addressOf(reporter, abi.encodeWithSignature("VAULT()"));
        if (!vOk || bound != vault) return;
        s.reporter = reporter;
        s.reporterOk = true;
        uint256 n = s.strategies.length;
        for (uint256 i; i < n; i++) {
            (bool ok, uint256 ts) = LensRead.uint256Of(
                reporter, abi.encodeWithSignature("lastReport(address)", s.strategies[i].strategy)
            );
            if (!ok) continue;
            if (!s.lastReportKnown || ts > s.lastReport) s.lastReport = ts;
            s.lastReportKnown = true;
        }
        (bool idleOk, uint256 vaultTs) = LensRead.uint256Of(reporter, abi.encodeWithSignature("lastVaultReport()"));
        if (!idleOk) return;
        if (!s.lastReportKnown || vaultTs > s.lastReport) s.lastReport = vaultTs;
        s.lastReportKnown = true;
    }

    function _fillCooldown(Snapshot memory s) internal view {
        if (!s.guard.ok) return;
        uint256 wait = s.guard.cooldown;
        uint256 n = s.strategies.length;
        for (uint256 i; i < n; i++) {
            (bool ok, uint256 last) = LensRead.uint256Of(
                s.guard.guard, abi.encodeWithSignature("lastMove(address)", s.strategies[i].strategy)
            );
            if (!ok) continue;
            s.strategies[i].lastMove = last;
            if (last != 0 && wait <= type(uint256).max - last && block.timestamp < last + wait) {
                s.strategies[i].cooldownRemaining = last + wait - block.timestamp;
            }
        }
        if (n == 0) return;
        s.guard.primaryLastMove = s.strategies[0].lastMove;
        s.guard.cooldownRemaining = s.strategies[0].cooldownRemaining;
    }

    function _fillFloor(Snapshot memory s) internal pure {
        if (!s.balancesKnown || !s.vaultMinimumKnown) return;
        uint256 binding = s.vaultMinimumIdle;
        if (s.guard.ok) {
            (bool ok, uint256 floor) = _mulBps(s.totalAssets, s.guard.minIdleBps);
            if (!ok) return;
            s.guardIdleFloor = floor;
            if (floor > binding) binding = floor;
        }
        s.bindingIdleFloor = binding;
        s.idleFloorKnown = true;
        s.aboveIdleFloor = s.idle >= binding;
    }

    function _classify(Snapshot memory s) internal view {
        if (!s.vaultOk || !s.shutdownKnown) {
            s.depositReason = REASON_UNAVAILABLE;
            return;
        }
        if (s.shutdown) {
            s.depositReason = REASON_SHUTDOWN;
            return;
        }
        if (!s.hookOk) {
            if (s.maxDepositKnown && s.maxDeposit > 0) {
                s.depositReason = REASON_OK;
                s.depositAvailable = true;
            } else if (s.maxDepositKnown) {
                s.depositReason = REASON_CAP;
            } else {
                s.depositReason = REASON_UNAVAILABLE;
            }
            return;
        }
        if (!s.launchUnpaused || (s.pausedUntil != 0 && block.timestamp < s.pausedUntil)) {
            s.depositReason = REASON_PAUSED;
            return;
        }
        if (!s.sequencerOk) {
            s.depositReason = REASON_SEQUENCER;
            return;
        }
        uint8 priceReason = _priceReason(s.feed);
        if (priceReason != REASON_OK) {
            s.depositReason = priceReason;
            return;
        }
        if (!s.maxDepositKnown) {
            s.depositReason = REASON_UNAVAILABLE;
            return;
        }
        if (s.maxDeposit == 0) {
            s.depositReason = REASON_CAP;
            return;
        }
        s.depositReason = REASON_OK;
        s.depositAvailable = true;
    }

    function _priceReason(Feed memory f) internal pure returns (uint8) {
        if (!f.ok || f.answer <= 0) return REASON_ORACLE;
        if (f.answeredInRound < f.roundId) return REASON_ORACLE;
        if (f.isStale) return REASON_STALE;
        uint256 price = uint256(f.answer);
        if (price < BaseConstants.DEPEG_MIN || price > BaseConstants.DEPEG_MAX) return REASON_DEPEG;
        return REASON_OK;
    }

    function _mulBps(uint256 amount, uint256 bps) internal pure returns (bool ok, uint256 value) {
        if (bps > BaseConstants.BPS) return (false, 0);
        if (amount > type(uint256).max / BaseConstants.BPS) return (false, 0);
        return (true, amount * bps / BaseConstants.BPS);
    }
}
