// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IReceiver} from "./interfaces/IReceiver.sol";
import {TestnetConstants} from "./testnet/TestnetConstants.sol";

interface ICreStrategy {
    function executeTrade(
        bytes32 intentId,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minAmountOut,
        uint24 poolFee,
        uint256 deadline
    ) external returns (uint256 amountOut);

    function flattenToUSDC(bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline)
        external
        returns (uint256 usdcOut);
}

interface ICreGuard {
    function setTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps) external;
}

/// @title VeriYieldCreReceiver
/// @notice Chainlink CRE consumer for the bounded trading strategy.
/// It holds no tokens and has no sweep. Trades and flattens call the strategy's
/// locked functions, so every cap, oracle check, cooldown, and breaker still
/// applies. Allocation calls only {AllocatorGuard.setTargetDebt}. The guardian
/// module can pause delivery. The TL72 timelock, which the Safe drives, manages
/// the forwarder and workflow lists and grants or revokes this contract's
/// trader and allocator roles when the receiver is swapped.
contract VeriYieldCreReceiver is ReentrancyGuard, IReceiver {
    uint8 public constant ACTION_EXECUTE_TRADE = 1;
    uint8 public constant ACTION_FLATTEN = 2;
    uint8 public constant ACTION_SET_TARGET_DEBT = 3;

    /// @dev Production KeystoneForwarder on Base Sepolia.
    address public constant BASE_SEPOLIA_FORWARDER = TestnetConstants.CRE_FORWARDER;
    /// @dev Simulation forwarder on Base Sepolia. It is a different contract from production.
    address public constant BASE_SEPOLIA_SIM_FORWARDER = TestnetConstants.CRE_SIM_FORWARDER;

    address public immutable STRATEGY;
    address public immutable GUARD;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;

    mapping(address => bool) public isForwarder;
    mapping(bytes32 => bool) public workflowIds;
    mapping(bytes10 => bool) public workflowNames;
    mapping(address => bool) public workflowOwners;

    /// @dev Last accepted nonce. The next report must be strictly greater.
    uint64 public lastNonce;
    bool public paused;

    event ReportAccepted(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, address indexed forwarder);
    event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason);
    event ForwarderUpdated(address indexed forwarder, bool ok);
    event WorkflowIdUpdated(bytes32 indexed id, bool ok);
    event WorkflowNameUpdated(bytes10 name, bool ok);
    event WorkflowOwnerUpdated(address indexed owner, bool ok);
    event ReceiverPaused(address indexed by);
    event ReceiverUnpaused(address indexed by);

    error NotForwarder();
    error BadMetadata();
    error WorkflowNotAllowed();
    error StaleNonce();
    error Expired();
    error UnknownAction();
    error BadPayload();
    error ReportPaused();
    error NotGovernor();
    error NotGuardian();
    error TwoKeyRequired();
    error BadParams();
    error CallFailed();

    struct Init {
        address strategy;
        address guard;
        address guardianModule;
        address timelock;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
    }

    constructor(Init memory init, address[] memory forwarders) {
        if (
            init.strategy == address(0) || init.guard == address(0) || init.guardianModule == address(0)
                || init.timelock == address(0) || init.workflowId == bytes32(0) || init.workflowOwner == address(0)
                || bytes(init.workflowName).length == 0
        ) revert BadParams();
        STRATEGY = init.strategy;
        GUARD = init.guard;
        GUARDIAN_MODULE = init.guardianModule;
        TIMELOCK = init.timelock;
        workflowIds[init.workflowId] = true;
        bytes10 encoded = encodeWorkflowName(init.workflowName);
        workflowNames[encoded] = true;
        workflowOwners[init.workflowOwner] = true;
        emit WorkflowIdUpdated(init.workflowId, true);
        emit WorkflowNameUpdated(encoded, true);
        emit WorkflowOwnerUpdated(init.workflowOwner, true);
        uint256 n = forwarders.length;
        for (uint256 i = 0; i < n; ++i) {
            if (forwarders[i] == address(0)) revert BadParams();
            isForwarder[forwarders[i]] = true;
            emit ForwarderUpdated(forwarders[i], true);
        }
    }

    /// @dev Refuses ETH. There is no token sweep and no path that keeps a balance.
    receive() external payable {
        revert BadParams();
    }

    /// @inheritdoc IERC165
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IReceiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    /// @notice SHA-256 the workflow name, keep the first 10 hex characters, and
    /// store those ASCII bytes. This is the `bytes10` the forwarder puts in metadata.
    /// `"my_workflow"` encodes as `0x62373666336165316465`.
    function encodeWorkflowName(string memory name) public pure returns (bytes10 encoded) {
        bytes32 hash = sha256(bytes(name));
        bytes memory hexits = new bytes(10);
        for (uint256 i = 0; i < 10; ++i) {
            uint8 value = uint8(hash[i / 2]);
            value = i % 2 == 0 ? value >> 4 : value & 0x0f;
            hexits[i] = value < 10 ? bytes1(uint8(0x30) + value) : bytes1(uint8(0x57) + value);
        }
        assembly {
            encoded := mload(add(hexits, 32))
        }
    }

    /// @notice CRE entrypoint. Only an allow-listed forwarder can call it.
    /// A stale, expired, paused, or unknown-workflow report is discarded: the
    /// event stays and the nonce does not move, so the forwarder does not retry
    /// it forever. An unknown action reverts. A strategy or guard revert is
    /// discarded the same way and does not consume the nonce, so a later report
    /// can retry once the cap or cooldown allows it.
    function onReport(bytes calldata metadata, bytes calldata report) external nonReentrant {
        if (!isForwarder[msg.sender]) revert NotForwarder();
        if (metadata.length != 62 && metadata.length != 64) {
            emit ReportRejected(bytes32(0), 0, 0, BadMetadata.selector);
            return;
        }
        (bytes32 workflowId, bytes10 workflowName, address workflowOwner) = _decodeMetadata(metadata);
        if (!workflowIds[workflowId] || !workflowNames[workflowName] || !workflowOwners[workflowOwner]) {
            emit ReportRejected(workflowId, 0, 0, WorkflowNotAllowed.selector);
            return;
        }
        (uint8 action, uint64 nonce, uint64 expiry, bytes memory payload) = abi.decode(report, (uint8, uint64, uint64, bytes));
        if (paused) {
            emit ReportRejected(workflowId, nonce, action, ReportPaused.selector);
            return;
        }
        if (nonce <= lastNonce) {
            emit ReportRejected(workflowId, nonce, action, StaleNonce.selector);
            return;
        }
        if (block.timestamp > uint256(expiry)) {
            emit ReportRejected(workflowId, nonce, action, Expired.selector);
            return;
        }
        if (action != ACTION_EXECUTE_TRADE && action != ACTION_FLATTEN && action != ACTION_SET_TARGET_DEBT) {
            revert UnknownAction();
        }
        if (!_dispatch(action, payload)) {
            emit ReportRejected(workflowId, nonce, action, CallFailed.selector);
            return;
        }
        lastNonce = nonce;
        emit ReportAccepted(workflowId, nonce, action, msg.sender);
    }

    function pause() external {
        if (!_isGuardian(msg.sender)) revert NotGuardian();
        paused = true;
        emit ReceiverPaused(msg.sender);
    }

    function unpause() external {
        if (!_isGuardian(msg.sender) && msg.sender != TIMELOCK) revert NotGuardian();
        paused = false;
        emit ReceiverUnpaused(msg.sender);
    }

    function setForwarder(address forwarder, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (forwarder == address(0)) revert BadParams();
        if (ok && !isForwarder[forwarder]) _requireTwoKey(keccak256(abi.encode("forwarder", forwarder, ok)));
        isForwarder[forwarder] = ok;
        emit ForwarderUpdated(forwarder, ok);
    }

    function setWorkflowId(bytes32 id, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (id == bytes32(0)) revert BadParams();
        if (ok && !workflowIds[id]) _requireTwoKey(keccak256(abi.encode("workflowId", id, ok)));
        workflowIds[id] = ok;
        emit WorkflowIdUpdated(id, ok);
    }

    /// @param name The raw workflow name. It is stored with {encodeWorkflowName}.
    function setWorkflowName(string calldata name, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (bytes(name).length == 0) revert BadParams();
        bytes10 encoded = encodeWorkflowName(name);
        if (ok && !workflowNames[encoded]) _requireTwoKey(keccak256(abi.encode("workflowName", encoded, ok)));
        workflowNames[encoded] = ok;
        emit WorkflowNameUpdated(encoded, ok);
    }

    function setWorkflowOwner(address owner, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (owner == address(0)) revert BadParams();
        if (ok && !workflowOwners[owner]) _requireTwoKey(keccak256(abi.encode("workflowOwner", owner, ok)));
        workflowOwners[owner] = ok;
        emit WorkflowOwnerUpdated(owner, ok);
    }

    function _dispatch(uint8 action, bytes memory payload) internal returns (bool ok) {
        if (action == ACTION_EXECUTE_TRADE) {
            if (payload.length != 224) revert BadPayload();
            (bytes32 intentId, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint24 poolFee, uint256 deadline) =
                abi.decode(payload, (bytes32, address, address, uint256, uint256, uint24, uint256));
            try ICreStrategy(STRATEGY)
                .executeTrade(intentId, tokenIn, tokenOut, amountIn, minAmountOut, poolFee, deadline) returns (uint256) {
                return true;
            } catch {
                return false;
            }
        }
        if (action == ACTION_FLATTEN) {
            if (payload.length != 160) revert BadPayload();
            (bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline) =
                abi.decode(payload, (bytes32, address, uint256, uint24, uint256));
            try ICreStrategy(STRATEGY).flattenToUSDC(intentId, tokenIn, minUsdcOut, poolFee, deadline) returns (uint256) {
                return true;
            } catch {
                return false;
            }
        }
        if (payload.length != 96) revert BadPayload();
        (address strategy, uint256 targetDebt, uint256 maxLossBps) = abi.decode(payload, (address, uint256, uint256));
        try ICreGuard(GUARD).setTargetDebt(strategy, targetDebt, maxLossBps) {
            return true;
        } catch {
            return false;
        }
    }

    /// @dev Identity is the first 62 bytes. A 64-byte word from the production
    /// forwarder keeps a `bytes2` report id after the owner. That id is not an allow-list field.
    function _decodeMetadata(bytes calldata metadata)
        internal
        pure
        returns (bytes32 workflowId, bytes10 workflowName, address workflowOwner)
    {
        workflowId = bytes32(metadata[0:32]);
        workflowName = bytes10(metadata[32:42]);
        workflowOwner = address(bytes20(metadata[42:62]));
    }

    function _isGuardian(address who) internal view returns (bool) {
        if (who == GUARDIAN_MODULE) return true;
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("guardian()"));
        return ok && data.length >= 32 && abi.decode(data, (address)) == who;
    }

    function _requireTwoKey(bytes32 op) internal view {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("twoKeyShutdown()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return;
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("operationConfirmed(bytes32)", op));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
    }
}
