// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseConstants} from "../libraries/BaseConstants.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {Reporter} from "../Reporter.sol";
import {TestnetVault} from "./TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "./TestnetDirectAaveStrategy.sol";

/// @title TestnetKeeper
/// @notice Permissionless caller for the live Base Sepolia vault.
/// Reports through {Reporter} when the 12h pace allows (or the strategy is
/// impaired), and moves idle USDC toward the 20% idle floor through
/// {AllocatorGuard}. The move never asks for more than the 25% / 24h epoch
/// budget, the strategy caps, or the idle floor. A 1h cooldown is a no-op.
///
/// This contract does not custody tokens, has no owner, and cannot change
/// roles. `allocate` works only after TL72 calls `AllocatorGuard.setAllocator`
/// for this address. That step is not done here.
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

    TestnetVault public immutable vault;
    TestnetDirectAaveStrategy public immutable strategy;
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
        if (block.chainid == BASE_MAINNET) revert MainnetBlocked();
        if (block.chainid != BASE_SEPOLIA && block.chainid != LOCAL) revert WrongChain(block.chainid);
        if (vault_ == address(0) || strategy_ == address(0) || reporter_ == address(0) || guard_ == address(0)) {
            revert BadParams();
        }
        vault = TestnetVault(vault_);
        strategy = TestnetDirectAaveStrategy(strategy_);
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
        (uint256 move, bytes32 skip) = _maxIncrease(plan.currentDebt);
        plan.allocateSkip = skip;
        if (move == 0) return plan;
        plan.canAllocate = true;
        plan.targetDebt = plan.currentDebt + move;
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

    function _maxIncrease(uint256 current) internal view returns (uint256 move, bytes32 skip) {
        if (!guard.allocators(address(this))) return (0, SKIP_NOT_ALLOCATOR);
        (bool approved, uint256 capAbs, uint256 capBps) = guard.configs(address(strategy));
        if (!approved) return (0, SKIP_NO_ROOM);

        uint256 assets = vault.totalAssets();
        uint256 idle = vault.totalIdle();
        if (assets == 0) return (0, SKIP_IDLE_FLOOR);
        uint256 minIdle = (assets * guard.minIdleBps()) / BaseConstants.BPS;
        if (idle <= minIdle) return (0, SKIP_IDLE_FLOOR);
        uint256 roomIdle = idle - minIdle;

        uint256 moved = guard.movedThisEpoch();
        if (block.timestamp >= guard.epochStart() + BaseConstants.EPOCH) moved = 0;
        uint256 budget = (assets * guard.epochMoveBps()) / BaseConstants.BPS;
        if (moved >= budget) return (0, SKIP_EPOCH);
        uint256 roomEpoch = budget - moved;

        uint256 capByBps = (assets * capBps) / BaseConstants.BPS;
        uint256 cap = capAbs < capByBps ? capAbs : capByBps;
        if (current >= cap) return (0, SKIP_NO_ROOM);
        uint256 roomCap = cap - current;

        move = roomIdle;
        if (roomEpoch < move) move = roomEpoch;
        if (roomCap < move) move = roomCap;
        if (move == 0) return (0, SKIP_NO_ROOM);

        uint256 last = guard.lastMove(address(strategy));
        if (last != 0 && block.timestamp < last + guard.cooldown()) return (0, SKIP_COOLDOWN);
    }

    function _notMainnet() internal view {
        if (block.chainid == BASE_MAINNET) revert MainnetBlocked();
    }
}
