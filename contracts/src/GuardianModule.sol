// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {IStrategyControl} from "./interfaces/IStrategyControl.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";

interface IHookDeRisk {
    function pauseFor(uint256 until) external;
    function lowerCap(uint256 newCap) external;
    function cap() external view returns (uint256);
}

interface ITimelockCancel {
    function cancel(bytes32 id) external;
    function hashOperation(address target, uint256 value, bytes calldata data, bytes32 predecessor, bytes32 salt)
        external
        view
        returns (bytes32);
}

interface ITimelockAdmin {
    function updateDelay(uint256 newDelay) external;
    function grantRole(bytes32 role, address account) external;
    function revokeRole(bytes32 role, address account) external;
    function renounceRole(bytes32 role, address callerConfirmation) external;
}

/// @title GuardianModule
/// @notice De-risk only. It cannot raise a cap, pause withdrawals, raise a
/// performance fee, redirect the fee recipient, or send tokens to an arbitrary
/// address. The guardian may zero the strategy fee on {StrategyManagerLock}.
/// Vault shutdown is guardian-alone until the owner Safe flips the one-way
/// two-key switch.
contract GuardianModule is ReentrancyGuard {
    address public immutable OWNER_SAFE;
    address public immutable VAULT;
    address public immutable TIMELOCK_48;
    address public immutable TIMELOCK_72;
    address public immutable DEPLOYER;
    /// @dev Testnet profile skips the Safe-threshold check. It does not weaken cancel rules.
    bool public immutable testnetMode;
    /// @dev Mainnet launch sets this. Two-key shutdown then requires getThreshold() >= 2.
    bool public immutable enforceSafeThreshold;

    mapping(bytes32 => bool) public operationConfirmed;

    address public guardian;
    address public hook;
    bool public hookSet;
    bool public closed;

    bool public twoKeyShutdown;
    uint256 public twoKeyEnabledAt;
    uint256 public shutdownAt;
    uint256 public shutdownProposalExpiry;
    address public shutdownProposer;
    bool public shutdownConfirmed;
    uint256 public confirmedAt;
    uint256 public confirmedExpiry;

    event DepositsPaused(address indexed by, uint256 until);
    event CapLowered(uint256 oldCap, uint256 newCap);
    event MaxDebtLowered(address indexed strategy, uint256 oldMax, uint256 newMax);
    event Deallocated(address indexed strategy, uint256 fromDebt, uint256 toDebt, uint256 maxLossBps);
    event StrategyShutdown(address indexed strategy);
    event EmergencyWithdraw(address indexed strategy, uint256 amount);
    event ShutdownProposed(address indexed by, uint256 expiresAt);
    event ShutdownConfirmed(address indexed by);
    event VaultShutdown(address indexed by, uint8 mode);
    event TwoKeyShutdownEnabled(address indexed by);
    event GuardianChanged(address indexed oldGuardian, address indexed newGuardian);
    event TimelockOpCancelled(address indexed timelock, bytes32 id);
    event OperationConfirmed(bytes32 indexed op);
    event HookSet(address indexed hook);
    event ConfigurationClosed();

    error NotGuardian();
    error NotOwner();
    error NotTimelock();
    error NotDeployer();
    error AlreadyClosed();
    error TwoKeyOn();
    error NoProposal();
    error NotLower();
    error LossTooHigh();
    error BadTarget();
    error AlreadyShutdown();
    error ProtectedOp();
    error SafeThreshold();

    uint8 public constant MODE_GUARDIAN = 0;
    uint8 public constant MODE_TWO_KEY = 1;

    constructor(
        address ownerSafe_,
        address guardian_,
        address vault_,
        address timelock48_,
        address timelock72_,
        address deployer_,
        bool testnetMode_,
        bool enforceSafeThreshold_
    ) {
        if (
            ownerSafe_ == address(0) || guardian_ == address(0) || vault_ == address(0) || timelock48_ == address(0)
                || timelock72_ == address(0) || deployer_ == address(0)
        ) revert BadTarget();
        if (ownerSafe_ == guardian_) revert BadTarget();
        if (testnetMode_ && enforceSafeThreshold_) revert BadTarget();
        OWNER_SAFE = ownerSafe_;
        guardian = guardian_;
        VAULT = vault_;
        TIMELOCK_48 = timelock48_;
        TIMELOCK_72 = timelock72_;
        DEPLOYER = deployer_;
        testnetMode = testnetMode_;
        enforceSafeThreshold = enforceSafeThreshold_;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    modifier onlyOwner() {
        if (msg.sender != OWNER_SAFE) revert NotOwner();
        _;
    }

    function setHook(address hook_) external {
        if (msg.sender != DEPLOYER || closed || hookSet) revert AlreadyClosed();
        if (hook_ == address(0)) revert BadTarget();
        hook = hook_;
        hookSet = true;
        emit HookSet(hook_);
    }

    function close() external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (!hookSet) revert AlreadyClosed();
        closed = true;
        emit ConfigurationClosed();
    }

    function setGuardian(address newGuardian) external {
        if (msg.sender != TIMELOCK_72) revert NotTimelock();
        if (newGuardian == address(0) || newGuardian == OWNER_SAFE) revert BadTarget();
        address previous = guardian;
        guardian = newGuardian;
        emit GuardianChanged(previous, newGuardian);
    }

    function pauseDeposits() external onlyGuardian {
        uint256 until = block.timestamp + BaseConstants.PAUSE_MAX;
        IHookDeRisk(hook).pauseFor(until);
        emit DepositsPaused(msg.sender, until);
    }

    function lowerCap(uint256 newCap) external onlyGuardian {
        uint256 oldCap = IHookDeRisk(hook).cap();
        if (newCap > oldCap) revert NotLower();
        IHookDeRisk(hook).lowerCap(newCap);
        emit CapLowered(oldCap, newCap);
    }

    function lowerMaxDebt(address strategy, uint256 newMax) external onlyGuardian {
        uint256 oldMax = IYearnVault(VAULT).strategies(strategy).max_debt;
        if (newMax > oldMax) revert NotLower();
        IYearnVault(VAULT).update_max_debt_for_strategy(strategy, newMax);
        emit MaxDebtLowered(strategy, oldMax, newMax);
    }

    function deallocate(address strategy, uint256 targetDebt, uint256 maxLossBps) external nonReentrant onlyGuardian {
        uint256 current = IYearnVault(VAULT).strategies(strategy).current_debt;
        if (targetDebt > current) revert NotLower();
        if (!IYearnVault(VAULT).isShutdown() && maxLossBps > BaseConstants.MAX_LOSS_BPS) revert LossTooHigh();
        uint256 updated = IYearnVault(VAULT).update_debt(strategy, targetDebt, maxLossBps);
        emit Deallocated(strategy, current, updated, maxLossBps);
    }

    function shutdownStrategy(address strategy) external onlyGuardian {
        if (IStrategyControl(strategy).emergencyAdmin() != address(this)) revert BadTarget();
        IStrategyControl(strategy).shutdownStrategy();
        emit StrategyShutdown(strategy);
    }

    function emergencyWithdraw(address strategy, uint256 amount) external nonReentrant onlyGuardian {
        if (IStrategyControl(strategy).emergencyAdmin() != address(this)) revert BadTarget();
        IStrategyControl(strategy).emergencyWithdraw(amount);
        emit EmergencyWithdraw(strategy, amount);
    }

    /// @notice Guardian pre-confirms one loosening hash for the deposit hook or
    /// the allocator guard. Required only when {enforceSafeThreshold} is set.
    /// {VeriYieldCreReceiver} and {VeriYieldCreKeeperAdapter} do not read this
    /// mapping. Their guardian calls `confirmWorkflowAdd`, `confirmWorkflowExpiry`,
    /// `confirmForwarder`, `confirmMaxNonceGap`, or `confirmMinGas` on that
    /// contract. A Safe guardian sends that call itself.
    function confirmOperation(bytes32 op) external onlyGuardian {
        operationConfirmed[op] = true;
        emit OperationConfirmed(op);
    }

    /// @notice True on the mainnet profile, where {enforceSafeThreshold} is set.
    /// The testnet profile leaves it false. The constructor rejects
    /// `testnetMode` together with {enforceSafeThreshold}, so the two profiles
    /// cannot be combined.
    function requiresLooseningConfirm() external view returns (bool) {
        return enforceSafeThreshold;
    }

    /// @notice Cancel one scheduled timelock operation. The payload is checked
    /// here so the guardian cannot cancel setGuardian, a timelock role change,
    /// or updateDelay. The owner Safe is also a canceller and can cancel those
    /// directly on the timelock.
    function cancelTimelockOp(
        address timelock,
        address target,
        uint256 value,
        bytes calldata data,
        bytes32 predecessor,
        bytes32 salt
    ) external onlyGuardian {
        if (timelock != TIMELOCK_48 && timelock != TIMELOCK_72) revert BadTarget();
        if (_protected(timelock, target, data)) revert ProtectedOp();
        bytes32 id = ITimelockCancel(timelock).hashOperation(target, value, data, predecessor, salt);
        ITimelockCancel(timelock).cancel(id);
        emit TimelockOpCancelled(timelock, id);
    }

    function shutdownVault() external nonReentrant onlyGuardian {
        if (twoKeyShutdown) revert TwoKeyOn();
        _shutdown(msg.sender, MODE_GUARDIAN);
    }

    function proposeShutdown() external onlyGuardian {
        uint256 expiry = block.timestamp + BaseConstants.SHUTDOWN_TTL;
        shutdownProposalExpiry = expiry;
        shutdownProposer = msg.sender;
        emit ShutdownProposed(msg.sender, expiry);
    }

    function confirmShutdown() external nonReentrant onlyOwner {
        uint256 expiry = shutdownProposalExpiry;
        if (expiry == 0 || block.timestamp > expiry) revert NoProposal();
        shutdownProposalExpiry = 0;
        shutdownConfirmed = true;
        confirmedAt = block.timestamp;
        confirmedExpiry = expiry;
        emit ShutdownConfirmed(msg.sender);
        _shutdown(msg.sender, MODE_TWO_KEY);
    }

    function enableTwoKeyShutdown() external onlyOwner {
        if (twoKeyShutdown) revert TwoKeyOn();
        if (enforceSafeThreshold) {
            (bool ok, bytes memory data) = OWNER_SAFE.staticcall(abi.encodeWithSignature("getThreshold()"));
            uint256 threshold = ok && data.length >= 32 ? abi.decode(data, (uint256)) : 0;
            if (threshold < 2) revert SafeThreshold();
        }
        twoKeyShutdown = true;
        twoKeyEnabledAt = block.timestamp;
        emit TwoKeyShutdownEnabled(msg.sender);
    }

    function _protected(address timelock, address target, bytes calldata data) internal view returns (bool) {
        if (data.length < 4) return true;
        bytes4 sel = bytes4(data);
        if (target == address(this) && sel == this.setGuardian.selector) return true;
        if (target == timelock) {
            if (sel == ITimelockAdmin.updateDelay.selector) return true;
            if (sel == ITimelockAdmin.grantRole.selector) return true;
            if (sel == ITimelockAdmin.revokeRole.selector) return true;
            if (sel == ITimelockAdmin.renounceRole.selector) return true;
        }
        return false;
    }

    function _shutdown(address by, uint8 mode) internal {
        if (IYearnVault(VAULT).isShutdown()) revert AlreadyShutdown();
        // Guardian-alone is already blocked when the switch is on. This keeps
        // the two paths from drifting if a future caller is added.
        if (twoKeyShutdown && !shutdownConfirmed) revert TwoKeyOn();
        shutdownAt = block.timestamp;
        IYearnVault(VAULT).shutdown_vault();
        emit VaultShutdown(by, mode);
    }
}
