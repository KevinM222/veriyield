// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseConstants} from "../libraries/BaseConstants.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {Reporter} from "../Reporter.sol";
import {TestnetVault} from "./TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "./TestnetDirectAaveStrategy.sol";

interface IKeeperStrategy {
    function estimatedAssets() external view returns (uint256);
}

/// @title TestnetKeeper
/// @notice Permissionless caller for the live Base Sepolia vault.
/// Reports through {Reporter} when the 12h pace allows (or the strategy is
/// impaired), and moves idle USDC toward the 20% idle floor through
/// {AllocatorGuard}. Excess idle is supplied to Aave. Idle under the floor
/// is pulled back from Aave, by the same epoch budget and cooldown. A move
/// that would exceed the 25% / 24h budget, the strategy caps, or the 1h
/// cooldown is a no-op. An increase never leaves idle under the floor.
///
/// This contract does not custody tokens, has no owner, and cannot change
/// roles. `allocate` works only after this address is an allocator on the
/// guard. On a fresh guard that grant is two-key. That step is not done here.
contract TestnetKeeper {
    uint256 internal constant BASE_MAINNET = 8453;
    uint256 internal constant BASE_SEPOLIA = 84532;
    uint256 internal constant LOCAL = 31337;

    bytes32 public constant SKIP_TOO_SOON = "TOO_SOON";
    bytes32 public constant SKIP_INACTIVE = "INACTIVE";
    bytes32 public constant SKIP_COOLDOWN = "COOLDOWN";
    bytes32 public constant SKIP_EPOCH = "EPOCH";
    bytes32 public constant SKIP_IDLE_FLOOR = "IDLE_FLOOR";
    bytes32 public constant SKIP_NO_ROOM = "NO_ROOM";
    bytes32 public constant SKIP_NOT_ALLOCATOR = "NOT_ALLOCATOR";

    /// @dev This keeper does not allow-list the simulation forwarder.
    /// `setAllocator` refuses a contract that does not return false here.
    function isForwarder(address) external pure returns (bool) {
        return false;
    }

    TestnetVault public immutable vault;
    IKeeperStrategy public immutable strategy;
    Reporter public immutable reporter;
    AllocatorGuard public immutable guard;

    event Reported();
    event ReportSkipped(bytes32 reason);
    event Allocated(uint256 oldDebt, uint256 newDebt);
    event AllocateSkipped(bytes32 reason);

    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BadParams();
    error NotAllocator();
    error NoCustody();

    struct Preview {
        bool canReport;
        bool canAllocate;
        uint256 currentDebt;
        uint256 targetDebt;
        bytes32 reportSkip;
        bytes32 allocateSkip;
    }

    constructor(address vault_, address strategy_, address reporter_, address guard_) {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
        if (!ChainConfig.isTestnet(block.chainid) && block.chainid != LOCAL) revert WrongChain(block.chainid);
        if (vault_ == address(0) || strategy_ == address(0) || reporter_ == address(0) || guard_ == address(0)) {
            revert BadParams();
        }
        vault = TestnetVault(vault_);
        strategy = IKeeperStrategy(strategy_);
        reporter = Reporter(reporter_);
        guard = AllocatorGuard(guard_);
    }

    receive() external payable {
        revert NoCustody();
    }

    fallback() external payable {
        revert NoCustody();
    }

    /// @notice Report if the pace allows, then allocate if this keeper is an allocator.
    /// A missing allocator role does not revert here: allocation is skipped.
    function poke() external returns (bool reported, bool allocated) {
        _notMainnet();
        reported = _report();
        if (guard.allocators(address(this))) allocated = _allocate();
    }

    /// @notice Call {Reporter.reportStrategy} when the 12h pace allows.
    /// Returns false and emits {ReportSkipped} when the call would be `TooSoon`
    /// or the strategy is inactive. An impaired strategy (booked debt more than
    /// 1 wei above the live estimate) reports immediately, matching Reporter.
    function report() external returns (bool) {
        _notMainnet();
        return _report();
    }

    /// @notice Move idle toward the 20% floor, inside the epoch cap and cooldown.
    /// Reverts {NotAllocator} until TL72 has granted this contract the allocator role.
    /// Supplies excess idle, or withdraws Aave debt when idle is under the floor.
    /// Returns false, without calling the guard, when the move would revert
    /// `EpochMoveExceeded`, `CooldownActive`, or `IdleFloor`.
    function allocate() external returns (bool) {
        _notMainnet();
        if (!guard.allocators(address(this))) revert NotAllocator();
        return _allocate();
    }

    function preview() external view returns (Preview memory) {
        _notMainnet();
        return _preview();
    }

    function _report() internal returns (bool) {
        (bool ok, bytes32 skip) = _reportable();
        if (!ok) {
            emit ReportSkipped(skip);
            return false;
        }
        reporter.reportStrategy(address(strategy));
        emit Reported();
        return true;
    }

    function _allocate() internal returns (bool) {
        Preview memory plan = _preview();
        if (!plan.canAllocate) {
            emit AllocateSkipped(plan.allocateSkip);
            return false;
        }
        guard.setTargetDebt(address(strategy), plan.targetDebt, BaseConstants.MAX_LOSS_BPS);
        emit Allocated(plan.currentDebt, plan.targetDebt);
        return true;
    }

    function _preview() internal view returns (Preview memory plan) {
        (plan.canReport, plan.reportSkip) = _reportable();
        plan.currentDebt = vault.strategies(address(strategy)).current_debt;
        (uint256 target, bytes32 skip) = _targetDebt(plan.currentDebt);
        plan.allocateSkip = skip;
        if (target == plan.currentDebt) return plan;
        plan.canAllocate = true;
        plan.targetDebt = target;
        plan.allocateSkip = bytes32(0);
    }

    function _reportable() internal view returns (bool ok, bytes32 skip) {
        if (vault.strategies(address(strategy)).activation == 0) return (false, SKIP_INACTIVE);
        if (_impaired() || block.timestamp >= reporter.lastReport(address(strategy)) + BaseConstants.REPORT_INTERVAL) {
            return (true, bytes32(0));
        }
        return (false, SKIP_TOO_SOON);
    }

    /// @dev Same shortfall Reporter treats as impaired. Dust of 1 wei is ignored.
    function _impaired() internal view returns (bool) {
        uint256 debt = vault.strategies(address(strategy)).current_debt;
        uint256 live = strategy.estimatedAssets();
        return debt > live && debt - live > 1;
    }

    /// @dev Next debt that walks idle toward `minIdleBps`. Equal to `current`
    /// means do not call the guard. A shortfall withdraws debt. Excess idle
    /// supplies it. Both directions share the epoch budget and the cooldown.
    function _targetDebt(uint256 current) internal view returns (uint256 target, bytes32 skip) {
        if (!guard.allocators(address(this))) return (current, SKIP_NOT_ALLOCATOR);
        (bool approved,,,) = _config(address(strategy));
        if (!approved) return (current, SKIP_NO_ROOM);

        uint256 assets = vault.totalAssets();
        if (assets == 0) return (current, SKIP_IDLE_FLOOR);
        uint256 idle = vault.totalIdle();
        uint256 minIdle = (assets * guard.minIdleBps()) / BaseConstants.BPS;
        uint256 roomEpoch = _epochRoom(assets);
        if (roomEpoch == 0) return (current, SKIP_EPOCH);
        // A 0 floor means idle 0 is already on the floor. Still pull if debt is
        // above the strategy cap. Idle cannot fall below 0, so a pull for a
        // shortfall only happens when the floor itself is above 0.
        if (idle < minIdle) (target, skip) = _pull(current, minIdle - idle, roomEpoch, assets);
        else if (_overCap(current, assets)) (target, skip) = _pull(current, 0, roomEpoch, assets);
        else if (idle == minIdle) return (current, SKIP_IDLE_FLOOR);
        else (target, skip) = _push(current, idle - minIdle, roomEpoch, assets);
        return _cooldown(current, target, skip);
    }

    function _epochRoom(uint256 assets) internal view returns (uint256) {
        uint256 moved = guard.movedThisEpoch();
        if (block.timestamp >= guard.epochStart() + BaseConstants.EPOCH) moved = 0;
        uint256 budget = (assets * guard.epochMoveBps()) / BaseConstants.BPS;
        if (moved >= budget) return 0;
        return budget - moved;
    }

    function _overCap(uint256 current, uint256 assets) internal view returns (bool) {
        (, uint256 capAbs, uint256 capBps,) = _config(address(strategy));
        uint256 capByBps = (assets * capBps) / BaseConstants.BPS;
        uint256 cap = capAbs < capByBps ? capAbs : capByBps;
        return current > cap;
    }

    /// @dev `assets - minIdle` can be 1 wei above the bps cap. The guard rejects
    /// a target above that cap, so the pull goes at least down to the cap.
    function _pull(uint256 current, uint256 short, uint256 roomEpoch, uint256 assets)
        internal
        view
        returns (uint256 target, bytes32 skip)
    {
        (, uint256 capAbs, uint256 capBps,) = _config(address(strategy));
        uint256 capByBps = (assets * capBps) / BaseConstants.BPS;
        uint256 cap = capAbs < capByBps ? capAbs : capByBps;
        uint256 want = short;
        if (current > cap && current - cap > want) want = current - cap;
        if (want > current) want = current;
        if (want > roomEpoch) {
            if (current <= roomEpoch || current - roomEpoch > cap) return (current, SKIP_EPOCH);
            want = roomEpoch;
        }
        if (want == 0) return (current, current == 0 ? SKIP_IDLE_FLOOR : SKIP_EPOCH);
        return (current - want, bytes32(0));
    }

    function _push(uint256 current, uint256 roomIdle, uint256 roomEpoch, uint256 assets)
        internal
        view
        returns (uint256 target, bytes32 skip)
    {
        (, uint256 capAbs, uint256 capBps,) = _config(address(strategy));
        uint256 capByBps = (assets * capBps) / BaseConstants.BPS;
        uint256 cap = capAbs < capByBps ? capAbs : capByBps;
        if (current >= cap) return (current, SKIP_NO_ROOM);
        uint256 move = roomIdle;
        if (roomEpoch < move) move = roomEpoch;
        uint256 roomCap = cap - current;
        if (roomCap < move) move = roomCap;
        if (move == 0) return (current, SKIP_NO_ROOM);
        return (current + move, bytes32(0));
    }

    function _cooldown(uint256 current, uint256 target, bytes32 skip) internal view returns (uint256, bytes32) {
        if (target == current) return (current, skip);
        uint256 last = guard.lastMove(address(strategy));
        if (last != 0 && block.timestamp < last + guard.cooldown()) return (current, SKIP_COOLDOWN);
        return (target, bytes32(0));
    }

    /// @dev The live guard returns three words. A guard built with a per-strategy
    /// loss cap returns four. The first three are the fields this keeper uses.
    function _config(address strategy_)
        internal
        view
        returns (bool approved, uint256 capAbs, uint256 capBps, uint256 maxLossBps)
    {
        (bool ok, bytes memory data) = address(guard).staticcall(abi.encodeWithSignature("configs(address)", strategy_));
        if (!ok || data.length < 96) return (false, 0, 0, BaseConstants.MAX_LOSS_BPS);
        (approved, capAbs, capBps) = abi.decode(data, (bool, uint256, uint256));
        if (data.length >= 128) {
            (, , , maxLossBps) = abi.decode(data, (bool, uint256, uint256, uint256));
        } else {
            maxLossBps = BaseConstants.MAX_LOSS_BPS;
        }
    }

    function _notMainnet() internal view {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
    }
}
