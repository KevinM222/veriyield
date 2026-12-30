// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IStrategyControl} from "./interfaces/IStrategyControl.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";
import {ChainConfig} from "./libraries/ChainConfig.sol";
import {SafeThreshold} from "./libraries/SafeThreshold.sol";

/// @title StrategyManagerLock
/// @notice Permanent `management` for one TokenizedStrategy. There is no
/// handoff, keeper, emergency admin, pause, or arbitrary call. Performance-fee
/// changes go through this lock: a raise or a recipient change needs TL72 and
/// the guardian, a lower needs TL72, and the guardian may zero the fee.
contract StrategyManagerLock is ReentrancyGuard {
    address public immutable OWNER;
    address public immutable DEPLOYER;
    address public immutable GUARDIAN_MODULE;
    /// @dev USDC this lock accepts as the strategy asset. Set at construction.
    address public immutable USDC;

    /// @notice Hard cap. TokenizedStrategy itself allows 5_000 bps.
    uint16 public constant MAX_PERFORMANCE_FEE_BPS = BaseConstants.MAX_PERFORMANCE_FEE_BPS;

    address public strategy;
    bool public accepted;
    bool public closed;

    struct PendingFee {
        uint64 expiry;
        uint16 fee;
        bool timelockApproved;
        bool guardianApproved;
        uint256 generation;
    }

    struct PendingRecipient {
        uint64 expiry;
        address recipient;
        bool timelockApproved;
        bool guardianApproved;
        uint256 generation;
    }

    PendingFee public pendingFee;
    PendingRecipient public pendingRecipient;
    uint256 public feeGeneration;
    uint256 public recipientGeneration;

    event UnlockTimeSet(uint256 oldUnlock, uint256 newUnlock);
    event ManagementAccepted(address strategy);
    event NameSet(string name);
    event ConfigurationClosed();
    event PerformanceFeeProposed(uint16 fee, address indexed by, uint256 expiresAt);
    event PerformanceFeeConfirmed(uint16 fee, address indexed by);
    event PerformanceFeeSet(uint16 oldFee, uint16 newFee, address indexed by);
    event PerformanceFeeZeroed(uint16 oldFee, address indexed by);
    event FeeRecipientProposed(address indexed recipient, address indexed by, uint256 expiresAt);
    event FeeRecipientConfirmed(address indexed recipient, address indexed by);
    event FeeRecipientSet(address indexed oldRecipient, address indexed newRecipient);
    event FeeProposalCancelled(address indexed by);
    event RecipientProposalCancelled(address indexed by);

    error NotOwner();
    error NotDeployer();
    error NotGuardian();
    error AlreadyClosed();
    error BadStrategy();
    error AlreadyAccepted();
    error FeeAboveCap();
    error NotSafe();
    error ProposalMismatch();
    error TwoKeyRequired();
    error NoProposal();
    error NoChange();
    error BadFee();

    constructor(address owner_, address deployer_, address guardianModule_) {
        if (owner_ == address(0) || deployer_ == address(0) || guardianModule_ == address(0)) revert NotOwner();
        OWNER = owner_;
        DEPLOYER = deployer_;
        GUARDIAN_MODULE = guardianModule_;
        USDC = ChainConfig.current().usdc;
    }

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    function commitStrategy(address strategy_) external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (closed || strategy != address(0)) revert AlreadyClosed();
        if (strategy_ == address(0)) revert BadStrategy();
        if (IStrategyControl(strategy_).asset() != USDC) revert BadStrategy();
        if (IStrategyControl(strategy_).pendingManagement() != address(this)) revert BadStrategy();
        strategy = strategy_;
    }

    /// @notice One-time accept. Clears pendingManagement inside TokenizedStrategy.
    function acceptManagement() external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (closed || accepted || strategy == address(0)) revert AlreadyAccepted();
        accepted = true;
        IStrategyControl(strategy).acceptManagement();
        emit ManagementAccepted(strategy);
    }

    function close() external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (!accepted) revert AlreadyAccepted();
        closed = true;
        emit ConfigurationClosed();
    }

    function setProfitMaxUnlockTime(uint256 newUnlock) external nonReentrant onlyOwner {
        uint256 oldUnlock = IStrategyControl(strategy).profitMaxUnlockTime();
        IStrategyControl(strategy).setProfitMaxUnlockTime(newUnlock);
        emit UnlockTimeSet(oldUnlock, newUnlock);
    }

    function setName(string calldata newName) external nonReentrant onlyOwner {
        IStrategyControl(strategy).setName(newName);
        emit NameSet(newName);
    }

    /// @notice Lower the performance fee. TL72 only. A raise reverts {TwoKeyRequired}.
    function setPerformanceFee(uint16 newFee) external nonReentrant onlyOwner {
        _requireCap(newFee);
        uint16 current = IStrategyControl(strategy).performanceFee();
        if (newFee == current) revert NoChange();
        if (newFee > current) revert TwoKeyRequired();
        if (newFee > 0) _requireSafeRecipient(IStrategyControl(strategy).performanceFeeRecipient());
        _clearFeeProposal();
        _writeFee(current, newFee);
    }

    /// @notice TL72 approval for a fee raise. Either key may go first.
    function proposePerformanceFee(uint16 newFee) external nonReentrant {
        if (msg.sender != OWNER) revert NotOwner();
        _approveFee(newFee, true);
    }

    /// @notice Guardian approval for a fee raise. The guardian EOA or the module may call.
    function confirmPerformanceFee(uint16 newFee) external nonReentrant {
        if (!_isGuardian(msg.sender)) revert NotGuardian();
        _approveFee(newFee, false);
    }

    /// @notice Set the fee to 0. Guardian, module, or TL72. Clears a pending raise.
    function zeroPerformanceFee() external nonReentrant {
        if (msg.sender != OWNER && !_isGuardian(msg.sender)) revert NotGuardian();
        uint16 current = IStrategyControl(strategy).performanceFee();
        _clearFeeProposal();
        if (current == 0) revert NoChange();
        IStrategyControl(strategy).setPerformanceFee(0);
        emit PerformanceFeeZeroed(current, msg.sender);
        emit PerformanceFeeSet(current, 0, msg.sender);
    }

    /// @notice TL72 approval for a recipient change. Either key may go first.
    function proposeFeeRecipient(address recipient) external nonReentrant {
        if (msg.sender != OWNER) revert NotOwner();
        _approveRecipient(recipient, true);
    }

    /// @notice Guardian approval for a recipient change.
    function confirmFeeRecipient(address recipient) external nonReentrant {
        if (!_isGuardian(msg.sender)) revert NotGuardian();
        _approveRecipient(recipient, false);
    }

    function cancelFeeProposal() external {
        if (msg.sender != OWNER && !_isGuardian(msg.sender)) revert NotOwner();
        if (pendingFee.expiry == 0 || pendingFee.generation != feeGeneration) revert NoProposal();
        _clearFeeProposal();
        emit FeeProposalCancelled(msg.sender);
    }

    function cancelRecipientProposal() external {
        if (msg.sender != OWNER && !_isGuardian(msg.sender)) revert NotOwner();
        if (pendingRecipient.expiry == 0 || pendingRecipient.generation != recipientGeneration) revert NoProposal();
        _clearRecipientProposal();
        emit RecipientProposalCancelled(msg.sender);
    }

    /// @notice True when `account` has code and `getThreshold()` returns at least 2.
    /// A look-alike that implements those two checks still passes. Owners can
    /// later drop the threshold. Those stay operational checks.
    function isSafeRecipient(address account) public view returns (bool) {
        if (account == address(0) || account.code.length == 0) return false;
        if (account == strategy || account == address(this) || account == OWNER || account == GUARDIAN_MODULE) {
            return false;
        }
        return SafeThreshold.atLeastTwo(account);
    }

    function _approveFee(uint16 newFee, bool fromTimelock) internal {
        _requireCap(newFee);
        uint16 current = IStrategyControl(strategy).performanceFee();
        if (newFee <= current) revert BadFee();
        _requireSafeRecipient(IStrategyControl(strategy).performanceFeeRecipient());
        // An expired proposal is dead. A new call replaces it instead of
        // requiring a cancel first. The fee still moves only after both keys
        // approve the new round.
        if (pendingFee.expiry != 0 && !_feeLive()) _clearFeeProposal();
        if (pendingFee.expiry == 0) {
            pendingFee.expiry = uint64(block.timestamp + BaseConstants.FEE_CHANGE_TTL);
            pendingFee.fee = newFee;
            pendingFee.generation = feeGeneration;
        } else if (pendingFee.fee != newFee) {
            revert BadFee();
        }
        if (fromTimelock) {
            if (pendingFee.timelockApproved) revert BadFee();
            pendingFee.timelockApproved = true;
            emit PerformanceFeeProposed(newFee, msg.sender, pendingFee.expiry);
        } else {
            if (pendingFee.guardianApproved) revert BadFee();
            pendingFee.guardianApproved = true;
            emit PerformanceFeeConfirmed(newFee, msg.sender);
        }
        if (pendingFee.timelockApproved && pendingFee.guardianApproved) {
            _clearFeeProposal();
            _writeFee(current, newFee);
        }
    }

    function _approveRecipient(address recipient, bool fromTimelock) internal {
        _requireSafeRecipient(recipient);
        address current = IStrategyControl(strategy).performanceFeeRecipient();
        if (recipient == current) revert NoChange();
        if (pendingRecipient.expiry != 0 && !_recipientLive()) _clearRecipientProposal();
        if (pendingRecipient.expiry == 0) {
            pendingRecipient.expiry = uint64(block.timestamp + BaseConstants.FEE_CHANGE_TTL);
            pendingRecipient.recipient = recipient;
            pendingRecipient.generation = recipientGeneration;
        } else if (pendingRecipient.recipient != recipient) {
            revert ProposalMismatch();
        }
        if (fromTimelock) {
            if (pendingRecipient.timelockApproved) revert BadFee();
            pendingRecipient.timelockApproved = true;
            emit FeeRecipientProposed(recipient, msg.sender, pendingRecipient.expiry);
        } else {
            if (pendingRecipient.guardianApproved) revert BadFee();
            pendingRecipient.guardianApproved = true;
            emit FeeRecipientConfirmed(recipient, msg.sender);
        }
        if (pendingRecipient.timelockApproved && pendingRecipient.guardianApproved) {
            address next = pendingRecipient.recipient;
            _clearRecipientProposal();
            IStrategyControl(strategy).setPerformanceFeeRecipient(next);
            emit FeeRecipientSet(current, next);
        }
    }

    function _writeFee(uint16 oldFee, uint16 newFee) internal {
        _requireCap(newFee);
        IStrategyControl(strategy).setPerformanceFee(newFee);
        emit PerformanceFeeSet(oldFee, newFee, msg.sender);
    }

    function _requireCap(uint16 fee) internal pure {
        if (fee > MAX_PERFORMANCE_FEE_BPS) revert FeeAboveCap();
    }

    function _requireSafeRecipient(address recipient) internal view {
        if (!isSafeRecipient(recipient)) revert NotSafe();
    }

    function _clearFeeProposal() internal {
        delete pendingFee;
        feeGeneration += 1;
    }

    function _clearRecipientProposal() internal {
        delete pendingRecipient;
        recipientGeneration += 1;
    }

    function _feeLive() internal view returns (bool) {
        return pendingFee.expiry != 0 && block.timestamp <= pendingFee.expiry && pendingFee.generation == feeGeneration;
    }

    function _recipientLive() internal view returns (bool) {
        return pendingRecipient.expiry != 0 && block.timestamp <= pendingRecipient.expiry
            && pendingRecipient.generation == recipientGeneration;
    }

    function _isGuardian(address who) internal view returns (bool) {
        if (who == GUARDIAN_MODULE) return true;
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("guardian()"));
        if (!ok || data.length < 32) return false;
        return abi.decode(data, (address)) == who;
    }
}
