// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";
import {CreSimGuard} from "./libraries/CreSimGuard.sol";

interface ITwoKey {
    function twoKeyShutdown() external view returns (bool);
}

/// @title AllocatorGuard
/// @notice The vault's DEBT_MANAGER. Allocators can move debt only inside
/// per-strategy caps, an idle floor, a 24h movement budget, a cooldown, and a
/// loss cap. Loosening a limit requires the guardian two-key switch.
/// Adding an allocator needs two keys: TL72 and the guardian. Removing one
/// needs either of those keys. Pending adds expire and can be cancelled.
contract AllocatorGuard is ReentrancyGuard {
    struct StrategyConfig {
        bool approved;
        uint256 capAbs;
        uint256 capBps;
        /// @dev Loss the allocator may pass to the vault for this strategy.
        /// The default is {BaseConstants.MAX_LOSS_BPS}. Raising it is a loosening.
        uint256 maxLossBps;
    }

    struct Params {
        address strategy;
        bool approved;
        uint256 capAbs;
        uint256 capBps;
        uint256 epochMoveBps;
        uint256 cooldown;
        uint256 minIdleBps;
    }

    address public immutable VAULT;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;

    mapping(address => StrategyConfig) public configs;
    mapping(address => bool) public allocators;
    mapping(address => uint256) public lastMove;

    /// @dev Pending two-key add. `expiry` 0 means there is no live proposal.
    struct PendingAllocatorAdd {
        uint64 expiry;
        bool timelockApproved;
        bool guardianApproved;
        uint256 generation;
    }

    mapping(address => PendingAllocatorAdd) public pendingAllocatorAdds;
    mapping(address => uint256) public allocatorAddGeneration;
    /// @dev True while this address is an allocator that was added by the
    /// constructor, {bootstrapAllocator}, or a completed two-key add.
    mapping(address => bool) public allocatorAddApproved;

    uint256 public movedThisEpoch;
    uint256 public epochStart;
    uint256 public epochMoveBps;
    uint256 public cooldown;
    uint256 public minIdleBps;

    event AllocationRequested(address indexed caller, address indexed strategy, uint256 target, uint256 maxLossBps);
    event AllocationExecuted(address indexed strategy, uint256 oldDebt, uint256 newDebt);
    event ParamsUpdated(
        address indexed strategy,
        bool approved,
        uint256 capAbs,
        uint256 capBps,
        uint256 epochMoveBps,
        uint256 minIdleBps,
        uint256 maxLossBps
    );
    event AllocatorSet(address indexed who, bool ok);
    event AllocatorAddProposed(address indexed who, address indexed by, uint256 expiresAt);
    event AllocatorAddConfirmed(address indexed who, address indexed by);
    event AllocatorAddCancelled(address indexed who, address indexed by);
    event MinIdleBpsSet(uint256 minIdleBps);

    error NotAllocator();
    error NotTimelock();
    error NotGuardian();
    error NotApproved();
    error NoChange();
    error AboveCapAbs();
    error AboveCapBps();
    error IdleFloor();
    error EpochMoveExceeded();
    error CooldownActive();
    error LossTooHigh();
    error AllocationUnchanged();
    error TwoKeyRequired();
    error NoProposal();
    error BadParams();

    /// @dev Deployer that may approve one extra strategy before {sealBootstrap}.
    /// Zero after the seal. Later approvals go through {setParams} and two-key.
    address public bootstrapper;

    constructor(address vault_, address guardianModule_, address timelock_, address allocator_, address aaveStrategy_) {
        if (
            vault_ == address(0) || guardianModule_ == address(0) || timelock_ == address(0) || allocator_ == address(0)
                || aaveStrategy_ == address(0)
        ) revert BadParams();
        VAULT = vault_;
        GUARDIAN_MODULE = guardianModule_;
        TIMELOCK = timelock_;
        allocators[allocator_] = true;
        allocatorAddApproved[allocator_] = true;
        bootstrapper = msg.sender;
        configs[aaveStrategy_] = StrategyConfig({
            approved: true,
            capAbs: BaseConstants.AAVE_CAP_ABS,
            capBps: BaseConstants.AAVE_CAP_BPS,
            maxLossBps: BaseConstants.MAX_LOSS_BPS
        });
        epochMoveBps = BaseConstants.EPOCH_MOVE_BPS;
        cooldown = BaseConstants.COOLDOWN;
        minIdleBps = BaseConstants.MIN_IDLE_BPS;
        epochStart = block.timestamp;
        emit AllocatorSet(allocator_, true);
        emit ParamsUpdated(
            aaveStrategy_,
            true,
            BaseConstants.AAVE_CAP_ABS,
            BaseConstants.AAVE_CAP_BPS,
            epochMoveBps,
            minIdleBps,
            BaseConstants.MAX_LOSS_BPS
        );
    }

    /// @notice Approve one strategy during deploy. The loss cap is set here so a
    /// trading strategy can start above the 10 bps default. Raising it later
    /// still needs two-key. One call, then {sealBootstrap}.
    function bootstrapStrategy(address strategy, uint256 capAbs, uint256 capBps, uint256 maxLossBps_) external {
        if (msg.sender != bootstrapper) revert NotTimelock();
        if (strategy == address(0) || configs[strategy].approved) revert BadParams();
        if (capBps > BaseConstants.BPS || maxLossBps_ == 0 || maxLossBps_ > BaseConstants.BPS) revert BadParams();
        configs[strategy] =
            StrategyConfig({approved: true, capAbs: capAbs, capBps: capBps, maxLossBps: maxLossBps_});
        emit ParamsUpdated(strategy, true, capAbs, capBps, epochMoveBps, minIdleBps, maxLossBps_);
    }

    /// @notice Set the idle floor during deploy, before {sealBootstrap}.
    /// The default remains {BaseConstants.MIN_IDLE_BPS} (0). Later changes
    /// go through {setParams}. A value above 10,000 bps reverts {BadParams}.
    function bootstrapMinIdleBps(uint256 minIdleBps_) external {
        if (msg.sender != bootstrapper) revert NotTimelock();
        if (minIdleBps_ > BaseConstants.BPS) revert BadParams();
        minIdleBps = minIdleBps_;
        emit MinIdleBpsSet(minIdleBps_);
    }

    /// @notice Close the deploy-time approval. The deployer calls this in the
    /// same transaction as construction.
    function sealBootstrap() external {
        if (msg.sender != bootstrapper && msg.sender != TIMELOCK) revert NotTimelock();
        bootstrapper = address(0);
    }

    /// @notice Add one allocator during deploy, before {sealBootstrap}. This is
    /// the only path that writes an allocator without a live two-key round.
    /// After the seal, every later add needs {proposeAllocator} and
    /// {confirmAllocator}.
    function bootstrapAllocator(address who) external {
        if (msg.sender != bootstrapper) revert NotTimelock();
        _checkNewAllocator(who);
        _clearPendingAdd(who);
        _writeAllocator(who);
    }

    function setTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps) external nonReentrant {
        if (!allocators[msg.sender]) revert NotAllocator();
        StrategyConfig memory cfg = configs[strategy];
        if (!cfg.approved) revert NotApproved();

        uint256 current = IYearnVault(VAULT).strategies(strategy).current_debt;
        if (targetDebt == current) revert NoChange();
        if (targetDebt > cfg.capAbs) revert AboveCapAbs();

        uint256 assets = IYearnVault(VAULT).totalAssets();
        if (targetDebt > (assets * cfg.capBps) / BaseConstants.BPS) revert AboveCapBps();

        if (targetDebt > current) {
            uint256 increase = targetDebt - current;
            uint256 idle = IYearnVault(VAULT).totalIdle();
            if (increase > idle) revert IdleFloor();
            uint256 postIdle = idle - increase;
            if (postIdle < (assets * minIdleBps) / BaseConstants.BPS) revert IdleFloor();
        }

        _rollEpoch();
        uint256 delta = targetDebt > current ? targetDebt - current : current - targetDebt;
        if (delta + movedThisEpoch > (assets * epochMoveBps) / BaseConstants.BPS) revert EpochMoveExceeded();
        // lastMove 0 means this strategy has not moved yet. A live chain is already
        // past cooldown after the unix epoch, but the zero check is the actual rule.
        if (lastMove[strategy] != 0 && block.timestamp < lastMove[strategy] + cooldown) revert CooldownActive();
        if (maxLossBps > cfg.maxLossBps) revert LossTooHigh();

        // Charge the requested move before the vault call. A partial fill still
        // consumes the full request, which is the stricter reading of the cap.
        // A revert rolls this back. nonReentrant blocks a callback from re-entering.
        movedThisEpoch += delta;
        lastMove[strategy] = block.timestamp;
        emit AllocationRequested(msg.sender, strategy, targetDebt, maxLossBps);
        uint256 updated = IYearnVault(VAULT).update_debt(strategy, targetDebt, maxLossBps);
        if (updated == current) revert AllocationUnchanged();
        emit AllocationExecuted(strategy, current, updated);
    }

    /// @notice Remove an allocator with one key. The timelock or the guardian
    /// (or the guardian module) may call this. Adding is not done here:
    /// an unauthorized caller reverts {NotTimelock} first, and `ok == true`
    /// from an authorized caller reverts {TwoKeyRequired}. Use
    /// {proposeAllocator} and {confirmAllocator}.
    function setAllocator(address who, bool ok) external {
        if (msg.sender != TIMELOCK && !_isGuardian(msg.sender)) revert NotTimelock();
        if (who == address(0)) revert BadParams();
        if (ok) revert TwoKeyRequired();
        _removeAllocator(who);
    }

    /// @notice Timelock approval for a pending add. Either key may go first.
    /// The add lands when both keys have approved and the pending round has
    /// not expired. A second call from the same key reverts {BadParams}.
    function proposeAllocator(address who) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        _approveAllocatorAdd(who, true);
    }

    /// @notice Guardian approval for a pending add. The guardian EOA or the
    /// guardian module may call this, matching the adapter `confirm*` pattern.
    /// `GuardianModule.confirmOperation` does not arm this mapping.
    function confirmAllocator(address who) external {
        if (!_isGuardian(msg.sender)) revert NotGuardian();
        _approveAllocatorAdd(who, false);
    }

    /// @notice Drop a pending add. The timelock or the guardian may cancel.
    /// A missing proposal reverts {NoProposal}. An expired proposal can still
    /// be cancelled so a later round can start.
    function cancelAllocatorAdd(address who) external {
        if (msg.sender != TIMELOCK && !_isGuardian(msg.sender)) revert NotTimelock();
        if (who == address(0)) revert BadParams();
        if (pendingAllocatorAdds[who].expiry == 0 || pendingAllocatorAdds[who].generation != allocatorAddGeneration[who])
        {
            revert NoProposal();
        }
        delete pendingAllocatorAdds[who];
        allocatorAddGeneration[who] += 1;
        emit AllocatorAddCancelled(who, msg.sender);
    }

    /// @notice Absolute caps, the epoch budget, the cooldown, and the idle floor.
    /// Any change that lets more capital move, or move sooner, requires two-key shutdown.
    function setParams(Params calldata next) external nonReentrant {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        if (next.strategy == address(0)) revert BadParams();
        if (
            next.capBps > BaseConstants.BPS || next.epochMoveBps > BaseConstants.BPS
                || next.minIdleBps > BaseConstants.BPS
        ) {
            revert BadParams();
        }
        StrategyConfig memory old = configs[next.strategy];
        bool loosening = (next.approved && !old.approved) || next.capAbs > old.capAbs || next.capBps > old.capBps
            || next.epochMoveBps > epochMoveBps || next.cooldown < cooldown || next.minIdleBps < minIdleBps;
        if (loosening && !ITwoKey(GUARDIAN_MODULE).twoKeyShutdown()) revert TwoKeyRequired();
        if (loosening && !_looseningOk(_paramsHash(next))) revert TwoKeyRequired();

        uint256 loss = old.maxLossBps;
        if (loss == 0 && !old.approved) loss = BaseConstants.MAX_LOSS_BPS;
        configs[next.strategy] = StrategyConfig({
            approved: next.approved, capAbs: next.capAbs, capBps: next.capBps, maxLossBps: loss
        });
        epochMoveBps = next.epochMoveBps;
        cooldown = next.cooldown;
        minIdleBps = next.minIdleBps;
        emit ParamsUpdated(
            next.strategy, next.approved, next.capAbs, next.capBps, next.epochMoveBps, next.minIdleBps, loss
        );
    }

    /// @notice Per-strategy loss cap. Raising it above the current cap is a loosening.
    function setMaxLossBps(address strategy, uint256 bps) external nonReentrant {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        if (strategy == address(0) || !configs[strategy].approved || bps > BaseConstants.BPS) revert BadParams();
        uint256 old = configs[strategy].maxLossBps;
        if (bps > old) _requireTwoKey(keccak256(abi.encode("maxLoss", strategy, bps)));
        configs[strategy].maxLossBps = bps;
        emit ParamsUpdated(strategy, true, configs[strategy].capAbs, configs[strategy].capBps, epochMoveBps, minIdleBps, bps);
    }

    function _requireTwoKey(bytes32 op) internal view {
        if (!ITwoKey(GUARDIAN_MODULE).twoKeyShutdown()) revert TwoKeyRequired();
        if (!_looseningOk(op)) revert TwoKeyRequired();
    }

    function _approveAllocatorAdd(address who, bool fromTimelock) internal {
        _checkNewAllocator(who);
        if (pendingAllocatorAdds[who].expiry != 0 && !_pendingLive(who)) revert NoProposal();
        if (pendingAllocatorAdds[who].expiry == 0) {
            pendingAllocatorAdds[who].expiry = uint64(block.timestamp + BaseConstants.ALLOCATOR_ADD_TTL);
            pendingAllocatorAdds[who].generation = allocatorAddGeneration[who];
        }
        if (fromTimelock) {
            if (pendingAllocatorAdds[who].timelockApproved) revert BadParams();
            pendingAllocatorAdds[who].timelockApproved = true;
            emit AllocatorAddProposed(who, msg.sender, pendingAllocatorAdds[who].expiry);
        } else {
            if (pendingAllocatorAdds[who].guardianApproved) revert BadParams();
            pendingAllocatorAdds[who].guardianApproved = true;
            emit AllocatorAddConfirmed(who, msg.sender);
        }
        if (pendingAllocatorAdds[who].timelockApproved && pendingAllocatorAdds[who].guardianApproved) {
            delete pendingAllocatorAdds[who];
            allocatorAddGeneration[who] += 1;
            _writeAllocator(who);
        }
    }

    function _checkNewAllocator(address who) internal view {
        if (who == address(0) || allocators[who]) revert BadParams();
        CreSimGuard.rejectSimReceiver(who);
    }

    function _writeAllocator(address who) internal {
        allocators[who] = true;
        allocatorAddApproved[who] = true;
        emit AllocatorSet(who, true);
    }

    function _removeAllocator(address who) internal {
        if (!allocators[who]) revert BadParams();
        allocators[who] = false;
        allocatorAddApproved[who] = false;
        _clearPendingAdd(who);
        emit AllocatorSet(who, false);
    }

    /// @dev Drop any one-sided approval and bump the generation so a later
    /// confirm or propose cannot finish a stale round.
    function _clearPendingAdd(address who) internal {
        delete pendingAllocatorAdds[who];
        allocatorAddGeneration[who] += 1;
    }

    function _pendingLive(address who) internal view returns (bool) {
        uint64 expiry = pendingAllocatorAdds[who].expiry;
        return expiry != 0 && block.timestamp <= expiry
            && pendingAllocatorAdds[who].generation == allocatorAddGeneration[who];
    }

    /// @dev Same guardian test as the CRE adapters: the module, or `guardian()`.
    function _isGuardian(address who) internal view returns (bool) {
        if (who == GUARDIAN_MODULE) return true;
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("guardian()"));
        if (!ok || data.length < 32) return false;
        return abi.decode(data, (address)) == who;
    }

    function _paramsHash(Params calldata next) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                next.strategy,
                next.approved,
                next.capAbs,
                next.capBps,
                next.epochMoveBps,
                next.cooldown,
                next.minIdleBps
            )
        );
    }

    /// @dev Production guardians pre-confirm the exact params hash. Lab and testnet do not.
    function _looseningOk(bytes32 op) internal view returns (bool) {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return true;
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("operationConfirmed(bytes32)", op));
        return ok && data.length >= 32 && abi.decode(data, (bool));
    }

    function _rollEpoch() internal {
        if (block.timestamp >= epochStart + BaseConstants.EPOCH) {
            uint256 steps = (block.timestamp - epochStart) / BaseConstants.EPOCH;
            epochStart += steps * BaseConstants.EPOCH;
            movedThisEpoch = 0;
        }
    }
}
