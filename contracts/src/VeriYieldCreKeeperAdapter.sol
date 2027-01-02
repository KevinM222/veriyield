// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IReceiver} from "./interfaces/IReceiver.sol";
import {ChainConfig} from "./libraries/ChainConfig.sol";
import {CreChain} from "./libraries/CreChain.sol";
import {TestnetConstants} from "./testnet/TestnetConstants.sol";

interface IKeeperPoke {
    function poke() external returns (bool reported, bool allocated);
}

/// @title VeriYieldCreKeeperAdapter
/// @notice Chainlink CRE consumer that pokes {TestnetKeeper}. It is not
/// {VeriYieldCreReceiver}. The receiver's actions 1-3 stay the trading and
/// allocation reports. This contract's only action is 4, and its nonce stream
/// is its own. The keeper address is an immutable, so a later v2 keeper is a
/// new deployment of this same contract.
///
/// The adapter holds no tokens, grants no roles, and does not need trader or
/// allocator. `TestnetKeeper.poke` is permissionless. The keeper, not this
/// contract, is the allocator. {CreSimGuard} still fail-closes `setTrader` and
/// `setAllocator` elsewhere. This contract's `isForwarder` is the forwarder
/// allow-list: a mapping read, false for the simulation forwarder.
///
/// Delivery matches the receiver. Only an allow-listed forwarder can call
/// `onReport`. The constructor rejects the simulation forwarder. A successful
/// poke, including one that reports nothing and allocates nothing, consumes
/// the nonce and returns. A reverted poke does not consume {lastNonce}.
/// {highestSeenNonce} has already advanced, so a run of failures cannot brick
/// the next nonce inside the gap. That is the receiver's pattern.
contract VeriYieldCreKeeperAdapter is ReentrancyGuard, IReceiver {
    uint8 public constant ACTION_POKE = 4;

    /// @dev Production KeystoneForwarder on Base Sepolia. The dry-run
    /// allow-lists this address and no other.
    address public constant BASE_SEPOLIA_FORWARDER = TestnetConstants.CRE_FORWARDER;

    /// @dev `gasleft()` required before `poke`. A poke that reports and
    /// allocates is about 423_000 gas. After the EIP-150 63/64 stipend,
    /// 500_000 leaves about 492_000 for the keeper. The timelock may raise
    /// the floor. It cannot be set under this default.
    uint256 public constant DEFAULT_MIN_GAS = 500_000;
    uint256 public constant MAX_MIN_GAS = 2_000_000;
    uint64 public constant DEFAULT_MAX_NONCE_GAP = 1000;
    uint64 public constant MAX_NONCE_GAP = 1_000_000;

    uint256 internal constant LOCAL = 31337;

    /// @dev Dry-run placeholders already committed in this repo. A real
    /// deploy passes the tuple `cre workflow deploy` prints. These values
    /// are not workflow IDs.
    bytes32 public constant PLACEHOLDER_KEEPER_WORKFLOW_ID = keccak256("veriyield.cre.keeper.placeholder");
    bytes32 public constant PLACEHOLDER_RECEIVER_WORKFLOW_ID = keccak256("veriyield.cre.workflow.placeholder");
    address public constant PLACEHOLDER_WORKFLOW_OWNER = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    address public constant PLACEHOLDER_WORKFLOW_OWNER_B = 0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249;

    address public immutable KEEPER;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;
    uint64 public immutable CHAIN_SELECTOR;

    mapping(address => bool) public isForwarder;
    mapping(bytes32 => bool) public allowedWorkflows;
    mapping(bytes32 => uint64) public workflowExpiry;

    uint64 public lastNonce;
    uint64 public highestSeenNonce;
    bool public paused;
    uint256 public minGas;
    uint64 public maxNonceGap;
    mapping(bytes32 => uint64) public workflowAddGeneration;
    mapping(bytes32 => uint64) public workflowExpiryGeneration;
    mapping(address => uint64) public forwarderGeneration;
    uint64 public nonceGapGeneration;
    uint64 public minGasGeneration;
    mapping(bytes32 => bool) internal looseningReady;

    event ReportAccepted(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, address indexed forwarder);
    event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason);
    event KeeperPoked(bytes32 indexed workflowId, uint64 indexed nonce, bool reported, bool allocated);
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
    error MainnetBlocked();
    error WrongDeploymentChain(uint256 chainId);
    error NoCustody();
    error PlaceholderWorkflow();
    error EmptyForwarders();

    struct Init {
        address keeper;
        address guardianModule;
        address timelock;
        uint64 chainSelector;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
    }

    constructor(Init memory init, address[] memory forwarders) {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
        CreChain.profile();
        if (
            init.keeper == address(0) || init.guardianModule == address(0) || init.timelock == address(0)
                || init.chainSelector == 0 || init.keeper.code.length == 0 || init.guardianModule.code.length == 0
                || init.timelock.code.length == 0
        ) revert BadParams();
        CreChain.requireSelector(init.chainSelector);
        _rejectUnusableWorkflow(init.workflowId, init.workflowName, init.workflowOwner);
        KEEPER = init.keeper;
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
            CreChain.requireForwarder(forwarders[i]);
            isForwarder[forwarders[i]] = true;
            emit ForwarderUpdated(forwarders[i], true);
        }
    }

    receive() external payable {
        revert NoCustody();
    }

    /// @inheritdoc IERC165
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IReceiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    /// @notice SHA-256 the workflow name, keep the first 10 hex characters, and
    /// store those ASCII bytes. `"veriyield-keeper"` encodes as
    /// `0x30383835353361616138`.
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

    function workflowKey(bytes32 id, bytes10 name, address workflowOwner) public pure returns (bytes32) {
        return keccak256(abi.encode(id, name, workflowOwner));
    }

    /// @notice CRE entrypoint. The report body is
    /// `abi.encode(uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes payload)`.
    /// Action 4 with an empty payload calls {IKeeperPoke.poke}. Any other action
    /// reverts {UnknownAction}. A non-empty payload reverts {BadPayload}.
    ///
    /// A discard returns without reverting, so the forwarder will not retry a
    /// report that cannot succeed. {NotForwarder}, {UnknownAction}, {BadPayload},
    /// and {InsufficientGas} revert. A keeper revert is a discard: {lastNonce}
    /// stays put and the workflow can submit that nonce again. `(false, false)`
    /// from `poke` is a successful no-op. The nonce is consumed and this call
    /// returns, so the forwarder does not retry stale work. A second delivery
    /// of that nonce is {StaleNonce} and does not call `poke`.
    function onReport(bytes calldata metadata, bytes calldata report) external nonReentrant {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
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
        if (action != ACTION_POKE) revert UnknownAction();
        if (payload.length != 0) revert BadPayload();
        _acceptPoke(workflowId, nonce);
    }

    /// @dev Separate frame so the report decode does not share a stack with the poke result.
    function _acceptPoke(bytes32 workflowId, uint64 nonce) internal {
        (bool ok, bool reported, bool allocated) = _poke();
        if (!ok) {
            emit ReportRejected(workflowId, nonce, ACTION_POKE, CallFailed.selector);
            return;
        }
        lastNonce = nonce;
        emit KeeperPoked(workflowId, nonce, reported, allocated);
        emit ReportAccepted(workflowId, nonce, ACTION_POKE, msg.sender);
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
        if (ok) CreChain.requireForwarder(forwarder);
        if (ok && !isForwarder[forwarder]) {
            bytes32 op = keccak256(abi.encode("forwarder", forwarder, forwarderGeneration[forwarder]));
            _consumeTwoKey(op);
            forwarderGeneration[forwarder] += 1;
        }
        isForwarder[forwarder] = ok;
        emit ForwarderUpdated(forwarder, ok);
    }

    function setWorkflow(bytes32 id, string calldata name, address workflowOwner, bool ok, uint64 expiry) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        _rejectUnusableWorkflow(id, name, workflowOwner);
        bytes10 encoded = encodeWorkflowName(name);
        bytes32 key = workflowKey(id, encoded, workflowOwner);
        if (ok && !allowedWorkflows[key]) {
            bytes32 op = keccak256(abi.encode("workflow", id, name, workflowOwner, expiry, workflowAddGeneration[key]));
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

    function resetNonce(uint64 nonce) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (nonce <= lastNonce) revert ResetNotForward();
        uint64 anchor = lastNonce > highestSeenNonce ? lastNonce : highestSeenNonce;
        if (uint256(nonce) > uint256(anchor) + uint256(maxNonceGap)) revert NonceGap();
        lastNonce = nonce;
        if (nonce > highestSeenNonce) highestSeenNonce = nonce;
        emit NonceReset(nonce);
    }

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

    /// @notice Guardian arms the current add of this exact tuple. There is no
    /// argument for a later generation. {GuardianModule.confirmOperation} does
    /// not arm this contract. A Safe guardian calls this function directly.
    function confirmWorkflowAdd(bytes32 id, string calldata name, address workflowOwner, uint64 expiry) external {
        bytes32 key = workflowKey(id, encodeWorkflowName(name), workflowOwner);
        _arm(keccak256(abi.encode("workflow", id, name, workflowOwner, expiry, workflowAddGeneration[key])));
    }

    function confirmWorkflowExpiry(bytes32 id, string calldata name, address workflowOwner, uint64 expiry) external {
        bytes32 key = workflowKey(id, encodeWorkflowName(name), workflowOwner);
        _arm(keccak256(abi.encode("workflowExpiry", id, name, workflowOwner, expiry, workflowExpiryGeneration[key])));
    }

    function confirmForwarder(address forwarder) external {
        if (forwarder == address(0) || forwarder == TestnetConstants.CRE_SIM_FORWARDER) revert BadParams();
        _arm(keccak256(abi.encode("forwarder", forwarder, forwarderGeneration[forwarder])));
    }

    function confirmMaxNonceGap(uint64 gap) external {
        if (gap == 0 || gap > MAX_NONCE_GAP) revert BadParams();
        _arm(keccak256(abi.encode("nonceGap", gap, nonceGapGeneration)));
    }

    function confirmMinGas(uint256 floor) external {
        if (floor < DEFAULT_MIN_GAS || floor > MAX_MIN_GAS) revert BadParams();
        _arm(keccak256(abi.encode("minGas", floor, minGasGeneration)));
    }

    /// @dev A normal revert does not move {lastNonce}. A call that returns with
    /// only the EIP-150 1/64 stipend left was out of gas and reverts the report.
    /// Success with anything other than two ABI words is treated as a failed poke.
    function _poke() internal returns (bool ok, bool reported, bool allocated) {
        if (gasleft() < minGas) revert InsufficientGas();
        bytes memory data = abi.encodeWithSelector(IKeeperPoke.poke.selector);
        uint256 stipend = gasleft();
        uint256 len = data.length;
        address target = KEEPER;
        assembly {
            ok := call(gas(), target, 0, add(data, 32), len, 0, 0)
        }
        if (!ok) {
            if (gasleft() <= stipend / 64) revert InsufficientGas();
            return (false, false, false);
        }
        uint256 size;
        assembly {
            size := returndatasize()
        }
        if (size != 64) return (false, false, false);
        bytes memory out = new bytes(64);
        assembly {
            returndatacopy(add(out, 32), 0, 64)
        }
        (reported, allocated) = abi.decode(out, (bool, bool));
    }

    /// @dev Zero values, the simulation forwarder, and the dry-run placeholder
    /// tuple already named in this repo are not a workflow. The real id is the
    /// 32-byte hash `cre workflow deploy` prints.
    function _rejectUnusableWorkflow(bytes32 id, string memory workflowName, address workflowOwner) internal pure {
        if (id == bytes32(0) || workflowOwner == address(0) || !_hasWorkflowName(workflowName)) revert BadParams();
        if (workflowOwner == TestnetConstants.CRE_SIM_FORWARDER) revert SimForwarder();
        if (
            id == PLACEHOLDER_KEEPER_WORKFLOW_ID || id == PLACEHOLDER_RECEIVER_WORKFLOW_ID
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

    function _arm(bytes32 op) internal {
        if (!_isGuardian(msg.sender)) revert NotGuardian();
        looseningReady[op] = true;
    }

    /// @dev Two-key must be on. When the module requires a confirmation, only
    /// the hash this contract's confirm* functions armed for the current
    /// generation is accepted. The module's `confirmOperation` mapping is not read.
    function _consumeTwoKey(bytes32 op) internal {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("twoKeyShutdown()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return;
        if (!looseningReady[op]) revert TwoKeyRequired();
        looseningReady[op] = false;
    }
}
