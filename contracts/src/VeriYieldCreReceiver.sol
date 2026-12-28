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
/// the forwarder list and the workflow tuple list, and grants or revokes this
/// contract's trader and allocator roles when the receiver is swapped.
///
/// Only the production Keystone forwarder belongs on a receiver that can trade.
/// The simulation forwarder accepts a report from anyone and skips signature
/// checks. `cre workflow simulate --broadcast` has to target a different
/// receiver that has no roles and no balance.
contract VeriYieldCreReceiver is ReentrancyGuard, IReceiver {
    uint8 public constant ACTION_EXECUTE_TRADE = 1;
    uint8 public constant ACTION_FLATTEN = 2;
    uint8 public constant ACTION_SET_TARGET_DEBT = 3;

    /// @dev Production KeystoneForwarder on Base Sepolia. This is the forwarder
    /// a funded receiver allow-lists. The simulation forwarder is not.
    address public constant BASE_SEPOLIA_FORWARDER = TestnetConstants.CRE_FORWARDER;

    /// @dev `gasleft()` required before the strategy or guard call. Covers
    /// `executeTrade` (about 472k) after the EIP-150 63/64 stipend. The timelock
    /// may raise it. It cannot be set lower.
    uint256 public constant DEFAULT_MIN_GAS = 500_000;
    /// @dev Timelock cannot raise the floor above this. A higher floor would
    /// revert every report before the strategy call.
    uint256 public constant MAX_MIN_GAS = 2_000_000;
    /// @dev Largest accepted jump above {lastNonce}. A valid report cannot
    /// set the nonce to `type(uint64).max` and brick later reports.
    uint64 public constant DEFAULT_MAX_NONCE_GAP = 1000;
    /// @dev Hard cap on {maxNonceGap}, including a two-key raise.
    uint64 public constant MAX_NONCE_GAP = 1_000_000;

    address public immutable STRATEGY;
    address public immutable GUARD;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;
    /// @dev Chainlink chain selector this receiver accepts. Base Sepolia is
    /// 10344971235874465080. A different selector is discarded.
    uint64 public immutable CHAIN_SELECTOR;

    mapping(address => bool) public isForwarder;
    /// @dev `keccak256(abi.encode(workflowId, encodedName, owner))`. More than one
    /// tuple may be set during a workflow rollover.
    mapping(bytes32 => bool) public allowedWorkflows;
    /// @dev Unix expiry for a tuple. Zero means the tuple does not expire.
    mapping(bytes32 => uint64) public workflowExpiry;

    /// @dev Last nonce that executed. The next execution must be strictly greater.
    uint64 public lastNonce;
    /// @dev Highest nonce on a report that passed the forwarder, the workflow
    /// tuple, the chain selector, and the receiver check. A wrong chain or a
    /// wrong receiver does not move it. Discards after that still do, so a run
    /// of real discards cannot lock the receiver.
    uint64 public highestSeenNonce;
    bool public paused;
    uint256 public minGas;
    uint64 public maxNonceGap;
    /// @dev Bumps after each add so a removed tuple needs a new confirmation.
    mapping(bytes32 => uint64) public workflowAddGeneration;
    mapping(bytes32 => uint64) public workflowExpiryGeneration;
    mapping(address => uint64) public forwarderGeneration;
    uint64 public nonceGapGeneration;
    uint64 public minGasGeneration;
    /// @dev Armed only for the generation that is current when the guardian confirms.
    mapping(bytes32 => bool) internal looseningReady;

    event ReportAccepted(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, address indexed forwarder);
    event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason);
    event ForwarderUpdated(address indexed forwarder, bool ok);
    event WorkflowUpdated(bytes32 indexed id, bytes10 name, address indexed owner, bool ok, uint64 expiry);
    event MinGasUpdated(uint256 floor);
    event NonceGapUpdated(uint64 gap);
    event NonceReset(uint64 nonce);
    event ReceiverPaused(address indexed by);
    event ReceiverUnpaused(address indexed by);

    error NotForwarder();
    error BadMetadata();
    error WorkflowNotAllowed();
    error WorkflowExpired();
    error StaleNonce();
    error NonceGap();
    error ResetNotForward();
    error SimForwarder();
    error Expired();
    error WrongChain();
    error WrongReceiver();
    error UnknownAction();
    error BadPayload();
    error ReportPaused();
    error NotGovernor();
    error NotGuardian();
    error TwoKeyRequired();
    error BadParams();
    error CallFailed();
    error InsufficientGas();
    error PlaceholderWorkflow();
    error EmptyForwarders();

    bytes32 public constant PLACEHOLDER_KEEPER_WORKFLOW_ID = keccak256("veriyield.cre.keeper.placeholder");
    bytes32 public constant PLACEHOLDER_RECEIVER_WORKFLOW_ID = keccak256("veriyield.cre.workflow.placeholder");
    bytes32 public constant PLACEHOLDER_REBALANCER_WORKFLOW_ID = keccak256("veriyield.cre.rebalancer.placeholder");
    address public constant PLACEHOLDER_WORKFLOW_OWNER = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    address public constant PLACEHOLDER_WORKFLOW_OWNER_B = 0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249;

    struct Init {
        address strategy;
        address guard;
        address guardianModule;
        address timelock;
        uint64 chainSelector;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
    }

    constructor(Init memory init, address[] memory forwarders) {
        if (
            init.strategy == address(0) || init.guard == address(0) || init.guardianModule == address(0)
                || init.timelock == address(0) || init.chainSelector == 0 || init.workflowId == bytes32(0)
                || init.workflowOwner == address(0) || bytes(init.workflowName).length == 0
                || init.strategy.code.length == 0 || init.guard.code.length == 0
                || init.guardianModule.code.length == 0 || init.timelock.code.length == 0
        ) revert BadParams();
        _rejectUnusableWorkflow(init.workflowId, init.workflowName, init.workflowOwner);
        STRATEGY = init.strategy;
        GUARD = init.guard;
        GUARDIAN_MODULE = init.guardianModule;
        TIMELOCK = init.timelock;
        CHAIN_SELECTOR = init.chainSelector;
        minGas = DEFAULT_MIN_GAS;
        maxNonceGap = DEFAULT_MAX_NONCE_GAP;
        bytes10 encoded = encodeWorkflowName(init.workflowName);
        bytes32 key = workflowKey(init.workflowId, encoded, init.workflowOwner);
        allowedWorkflows[key] = true;
        emit WorkflowUpdated(init.workflowId, encoded, init.workflowOwner, true, 0);
        emit MinGasUpdated(DEFAULT_MIN_GAS);
        emit NonceGapUpdated(DEFAULT_MAX_NONCE_GAP);
        uint256 n = forwarders.length;
        if (n == 0) revert EmptyForwarders();
        for (uint256 i = 0; i < n; ++i) {
            if (forwarders[i] == address(0)) revert BadParams();
            if (forwarders[i] == TestnetConstants.CRE_SIM_FORWARDER) revert SimForwarder();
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

    /// @notice Tuple key for the workflow allow-list. `name` is the encoded
    /// `bytes10`, the same bytes metadata carries, not the plaintext.
    function workflowKey(bytes32 id, bytes10 name, address workflowOwner) public pure returns (bytes32) {
        return keccak256(abi.encode(id, name, workflowOwner));
    }

    /// @notice CRE entrypoint. Only an allow-listed forwarder can call it.
    /// Metadata from both Base Sepolia forwarders is 64 bytes. A stale, expired,
    /// paused, wrong-chain, wrong-receiver, out-of-range-nonce, or unknown-workflow
    /// report is discarded: the event stays and the nonce does not move. The
    /// forwarder records that return as success, so the workflow must watch
    /// {ReportRejected}. An unknown action reverts. A strategy or guard revert
    /// is discarded the same way and does not consume the nonce. A call that
    /// does not have `minGas`, or that dies on the EIP-150 stipend, reverts
    /// {InsufficientGas} so the forwarder records a failure and can retry.
    function onReport(bytes calldata metadata, bytes calldata report) external nonReentrant {
        if (!isForwarder[msg.sender]) revert NotForwarder();
        if (metadata.length != 64) {
            emit ReportRejected(bytes32(0), 0, 0, BadMetadata.selector);
            return;
        }
        (bytes32 workflowId, bytes10 workflowName, address workflowOwner) = _decodeMetadata(metadata);
        bytes32 key = workflowKey(workflowId, workflowName, workflowOwner);
        if (!allowedWorkflows[key]) {
            emit ReportRejected(workflowId, 0, 0, WorkflowNotAllowed.selector);
            return;
        }
        uint64 tupleExpiry = workflowExpiry[key];
        if (tupleExpiry != 0 && block.timestamp > tupleExpiry) {
            emit ReportRejected(workflowId, 0, 0, WorkflowExpired.selector);
            return;
        }
        (uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes memory payload) =
            abi.decode(report, (uint8, uint64, uint64, uint64, address, bytes));
        uint64 anchor = lastNonce > highestSeenNonce ? lastNonce : highestSeenNonce;
        if (uint256(nonce) > uint256(anchor) + uint256(maxNonceGap)) {
            emit ReportRejected(workflowId, nonce, action, NonceGap.selector);
            return;
        }
        if (chainSelector != CHAIN_SELECTOR) {
            emit ReportRejected(workflowId, nonce, action, WrongChain.selector);
            return;
        }
        if (receiver != address(this)) {
            emit ReportRejected(workflowId, nonce, action, WrongReceiver.selector);
            return;
        }
        if (nonce > highestSeenNonce) highestSeenNonce = nonce;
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
        if (ok && forwarder == TestnetConstants.CRE_SIM_FORWARDER) revert SimForwarder();
        if (forwarder == address(0)) revert BadParams();
        if (ok && !isForwarder[forwarder]) {
            bytes32 op = keccak256(abi.encode("forwarder", forwarder, forwarderGeneration[forwarder]));
            _consumeTwoKey(op);
            forwarderGeneration[forwarder] += 1;
        }
        isForwarder[forwarder] = ok;
        emit ForwarderUpdated(forwarder, ok);
    }

    /// @notice Allow or remove one `(id, name, owner)` tuple. `name` is the
    /// plaintext workflow name. `expiry` is a unix time on an allowed tuple, or
    /// zero for no expiry. Adding a tuple needs the guardian two-key switch.
    /// Pushing an existing expiry later, or clearing it, needs two-key too.
    /// An old tuple can stay allowed, with an expiry, while the new one is added.
    function setWorkflow(bytes32 id, string calldata name, address workflowOwner, bool ok, uint64 expiry) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        _rejectUnusableWorkflow(id, name, workflowOwner);
        bytes10 encoded = encodeWorkflowName(name);
        bytes32 key = workflowKey(id, encoded, workflowOwner);
        if (ok && !allowedWorkflows[key]) {
            bytes32 op = keccak256(
                abi.encode("workflow", id, name, workflowOwner, expiry, workflowAddGeneration[key])
            );
            _consumeTwoKey(op);
            workflowAddGeneration[key] += 1;
        }
        if (ok && allowedWorkflows[key]) {
            uint64 prev = workflowExpiry[key];
            if ((expiry == 0 && prev != 0) || (prev != 0 && expiry > prev)) {
                bytes32 op = keccak256(
                    abi.encode("workflowExpiry", id, name, workflowOwner, expiry, workflowExpiryGeneration[key])
                );
                _consumeTwoKey(op);
                workflowExpiryGeneration[key] += 1;
            }
        }
        allowedWorkflows[key] = ok;
        workflowExpiry[key] = ok ? expiry : 0;
        emit WorkflowUpdated(id, encoded, workflowOwner, ok, ok ? expiry : 0);
    }

    /// @notice Set how far above {lastNonce} the next nonce may sit. Zero is
    /// rejected. Raising the gap needs the guardian two-key switch.
    function setMaxNonceGap(uint64 gap) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (gap == 0 || gap > MAX_NONCE_GAP) revert BadParams();
        if (gap > maxNonceGap) {
            bytes32 op = keccak256(abi.encode("nonceGap", gap, nonceGapGeneration));
            _consumeTwoKey(op);
            nonceGapGeneration += 1;
        }
        maxNonceGap = gap;
        emit NonceGapUpdated(gap);
    }

    /// @notice Move {lastNonce} forward. Only TL72. A backwards value would
    /// let an unexpired report execute again, so `nonce` must be greater than
    /// the current {lastNonce}.
    function resetNonce(uint64 nonce) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (nonce <= lastNonce) revert ResetNotForward();
        uint64 anchor = lastNonce > highestSeenNonce ? lastNonce : highestSeenNonce;
        if (uint256(nonce) > uint256(anchor) + uint256(maxNonceGap)) revert NonceGap();
        lastNonce = nonce;
        if (nonce > highestSeenNonce) highestSeenNonce = nonce;
        emit NonceReset(nonce);
    }

    /// @notice Raise or restore the gas floor. The floor cannot go under
    /// {DEFAULT_MIN_GAS}. Lowering it, while staying at or above that default,
    /// needs the guardian two-key switch.
    function setMinGas(uint256 floor) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (floor < DEFAULT_MIN_GAS || floor > MAX_MIN_GAS) revert BadParams();
        if (floor < minGas) {
            bytes32 op = keccak256(abi.encode("minGas", floor, minGasGeneration));
            _consumeTwoKey(op);
            minGasGeneration += 1;
        }
        minGas = floor;
        emit MinGasUpdated(floor);
    }

    function _dispatch(uint8 action, bytes memory payload) internal returns (bool ok) {
        if (gasleft() < minGas) revert InsufficientGas();
        if (action == ACTION_EXECUTE_TRADE) {
            if (payload.length != 224) revert BadPayload();
            (
                bytes32 intentId,
                address tokenIn,
                address tokenOut,
                uint256 amountIn,
                uint256 minAmountOut,
                uint24 poolFee,
                uint256 deadline
            ) = abi.decode(payload, (bytes32, address, address, uint256, uint256, uint24, uint256));
            return _callOrStarve(
                STRATEGY,
                abi.encodeCall(
                    ICreStrategy.executeTrade, (intentId, tokenIn, tokenOut, amountIn, minAmountOut, poolFee, deadline)
                )
            );
        }
        if (action == ACTION_FLATTEN) {
            if (payload.length != 160) revert BadPayload();
            (bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline) =
                abi.decode(payload, (bytes32, address, uint256, uint24, uint256));
            return _callOrStarve(
                STRATEGY, abi.encodeCall(ICreStrategy.flattenToUSDC, (intentId, tokenIn, minUsdcOut, poolFee, deadline))
            );
        }
        if (payload.length != 96) revert BadPayload();
        (address strategy, uint256 targetDebt, uint256 maxLossBps) = abi.decode(payload, (address, uint256, uint256));
        return _callOrStarve(GUARD, abi.encodeCall(ICreGuard.setTargetDebt, (strategy, targetDebt, maxLossBps)));
    }

    /// @dev A normal revert is a failed call and does not move the nonce. A call
    /// that returns with only the EIP-150 1/64 stipend left was out of gas. That
    /// reverts the report so the forwarder can retry it.
    function _callOrStarve(address target, bytes memory data) internal returns (bool ok) {
        uint256 stipend = gasleft();
        uint256 len = data.length;
        assembly {
            ok := call(gas(), target, 0, add(data, 32), len, 0, 0)
        }
        if (ok) return true;
        if (gasleft() <= stipend / 64) revert InsufficientGas();
        return false;
    }

    /// @dev The first 62 bytes are the workflow identity. Byte 62 is the `bytes2`
    /// report id both forwarders append. The id is not an allow-list field.
    /// @dev Zero values, the simulation forwarder, and the dry-run placeholder
    /// tuple already named in this repo are not a workflow. Same check as
    /// {VeriYieldCreKeeperAdapter}.
    function _rejectUnusableWorkflow(bytes32 id, string memory workflowName, address workflowOwner) internal pure {
        if (id == bytes32(0) || workflowOwner == address(0) || !_hasWorkflowName(workflowName)) revert BadParams();
        if (workflowOwner == TestnetConstants.CRE_SIM_FORWARDER) revert SimForwarder();
        if (
            id == PLACEHOLDER_KEEPER_WORKFLOW_ID || id == PLACEHOLDER_RECEIVER_WORKFLOW_ID
                || id == PLACEHOLDER_REBALANCER_WORKFLOW_ID
                || workflowOwner == PLACEHOLDER_WORKFLOW_OWNER || workflowOwner == PLACEHOLDER_WORKFLOW_OWNER_B
        ) revert PlaceholderWorkflow();
    }

    function _hasWorkflowName(string memory workflowName) internal pure returns (bool) {
        bytes memory raw = bytes(workflowName);
        if (raw.length == 0) return false;
        for (uint256 i = 0; i < raw.length; ++i) {
            if (raw[i] != 0x20) return true;
        }
        return false;
    }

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

    /// @notice Guardian arms the current add of this exact tuple. There is no
    /// argument for a later generation, so a future add cannot be pre-confirmed.
    function confirmWorkflowAdd(bytes32 id, string calldata name, address workflowOwner, uint64 expiry) external {
        bytes32 key = workflowKey(id, encodeWorkflowName(name), workflowOwner);
        _arm(keccak256(abi.encode("workflow", id, name, workflowOwner, expiry, workflowAddGeneration[key])));
    }

    /// @notice Guardian arms clearing or extending this tuple to `expiry`.
    function confirmWorkflowExpiry(bytes32 id, string calldata name, address workflowOwner, uint64 expiry) external {
        bytes32 key = workflowKey(id, encodeWorkflowName(name), workflowOwner);
        _arm(keccak256(abi.encode("workflowExpiry", id, name, workflowOwner, expiry, workflowExpiryGeneration[key])));
    }

    /// @notice Guardian arms adding this forwarder at the current generation.
    function confirmForwarder(address forwarder) external {
        if (forwarder == address(0) || forwarder == TestnetConstants.CRE_SIM_FORWARDER) revert BadParams();
        _arm(keccak256(abi.encode("forwarder", forwarder, forwarderGeneration[forwarder])));
    }

    /// @notice Guardian arms raising the nonce gap to this exact value.
    function confirmMaxNonceGap(uint64 gap) external {
        if (gap == 0 || gap > MAX_NONCE_GAP) revert BadParams();
        _arm(keccak256(abi.encode("nonceGap", gap, nonceGapGeneration)));
    }

    /// @notice Guardian arms lowering the gas floor to this exact value.
    function confirmMinGas(uint256 floor) external {
        if (floor < DEFAULT_MIN_GAS || floor > MAX_MIN_GAS) revert BadParams();
        _arm(keccak256(abi.encode("minGas", floor, minGasGeneration)));
    }

    function _arm(bytes32 op) internal {
        if (!_isGuardian(msg.sender)) revert NotGuardian();
        looseningReady[op] = true;
    }

    /// @dev Two-key must be on. When the module requires a confirmation, only
    /// the hash the guardian armed for the current generation is accepted, and
    /// that arm is cleared.
    function _consumeTwoKey(bytes32 op) internal {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("twoKeyShutdown()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return;
        if (!looseningReady[op]) revert TwoKeyRequired();
        looseningReady[op] = false;
    }
}
