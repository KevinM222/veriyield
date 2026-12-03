// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";

interface ITwoKey {
    function twoKeyShutdown() external view returns (bool);
}

/// @title AllocatorGuard
/// @notice The vault's DEBT_MANAGER. Allocators can move debt only inside
/// per-strategy caps, an idle floor, a 24h movement budget, a cooldown, and a
/// loss cap. Loosening a limit requires the guardian two-key switch.
contract AllocatorGuard is ReentrancyGuard {
    struct StrategyConfig {
        bool approved;
        uint256 capAbs;
        uint256 capBps;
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
        uint256 minIdleBps
    );
    event AllocatorSet(address indexed who, bool ok);

    error NotAllocator();
    error NotTimelock();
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
    error BadParams();

    constructor(address vault_, address guardianModule_, address timelock_, address allocator_, address aaveStrategy_) {
        if (
            vault_ == address(0) || guardianModule_ == address(0) || timelock_ == address(0) || allocator_ == address(0)
                || aaveStrategy_ == address(0)
        ) revert BadParams();
        VAULT = vault_;
        GUARDIAN_MODULE = guardianModule_;
        TIMELOCK = timelock_;
        allocators[allocator_] = true;
        configs[aaveStrategy_] =
            StrategyConfig({approved: true, capAbs: BaseConstants.AAVE_CAP_ABS, capBps: BaseConstants.AAVE_CAP_BPS});
        epochMoveBps = BaseConstants.EPOCH_MOVE_BPS;
        cooldown = BaseConstants.COOLDOWN;
        minIdleBps = BaseConstants.MIN_IDLE_BPS;
        epochStart = block.timestamp;
        emit AllocatorSet(allocator_, true);
        emit ParamsUpdated(
            aaveStrategy_, true, BaseConstants.AAVE_CAP_ABS, BaseConstants.AAVE_CAP_BPS, epochMoveBps, minIdleBps
        );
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
        if (maxLossBps > BaseConstants.MAX_LOSS_BPS) revert LossTooHigh();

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

    function setAllocator(address who, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        if (who == address(0)) revert BadParams();
        allocators[who] = ok;
        emit AllocatorSet(who, ok);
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

        configs[next.strategy] = StrategyConfig({approved: next.approved, capAbs: next.capAbs, capBps: next.capBps});
        epochMoveBps = next.epochMoveBps;
        cooldown = next.cooldown;
        minIdleBps = next.minIdleBps;
        emit ParamsUpdated(next.strategy, next.approved, next.capAbs, next.capBps, next.epochMoveBps, next.minIdleBps);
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
