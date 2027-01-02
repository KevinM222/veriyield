// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IAggregatorV3} from "./interfaces/IChainlink.sol";
import {IReceiver} from "./interfaces/IReceiver.sol";
import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";
import {ChainConfig} from "./libraries/ChainConfig.sol";
import {CreChain} from "./libraries/CreChain.sol";
import {TestnetConstants} from "./testnet/TestnetConstants.sol";

interface IRebalancerGuard {
    function setTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps) external;

    function configs(address strategy)
        external
        view
        returns (bool approved, uint256 capAbs, uint256 capBps, uint256 maxLossBps);

    function allocators(address who) external view returns (bool);

    function epochMoveBps() external view returns (uint256);

    function movedThisEpoch() external view returns (uint256);

    function epochStart() external view returns (uint256);

    function lastMove(address strategy) external view returns (uint256);

    function cooldown() external view returns (uint256);

    function minIdleBps() external view returns (uint256);
}

interface IStrategyShutdown {
    function isShutdown() external view returns (bool);
}

/// @title VeriYieldCreRebalancerAdapter
/// @notice Chainlink CRE consumer for Agent 3B. Its only action is 5, a
/// bounded `AllocatorGuard.setTargetDebt`. Actions 1-3 stay on
/// {VeriYieldCreReceiver}. Action 4 stays on {VeriYieldCreKeeperAdapter}.
/// This adapter's nonce stream is its own.
///
/// Workflow identity, forwarder allow-list, nonce gap, pause, and two-key
/// loosening match the keeper adapter. The constructor rejects the placeholder
/// tuple, a whitespace name, and the simulation forwarder as owner. The
/// adapter holds no tokens. It is not an allocator until TL72 grants that
/// role. Every successful report still goes through {AllocatorGuard}, so this
/// contract cannot loosen a cap, the idle floor, the 24h budget, the cooldown,
/// or the loss cap. Extra checks here only reject more reports: feed freshness
/// and peg, an inactive or shut strategy, a strategy other than {STRATEGY},
/// and a per-report delta above {maxDeltaBps}. Before any allocation, the
/// adapter also reads the L2 sequencer uptime feed when sequencerMode is
/// REAL, and reverts when the sequencer is down, still inside the grace
/// period (strictly more than one hour after recovery), or the round is
/// invalid. NONE skips that feed and still applies the price staleness check.
contract VeriYieldCreRebalancerAdapter is ReentrancyGuard, IReceiver {
    uint8 public constant ACTION_SET_TARGET_DEBT = 5;

    address public constant BASE_SEPOLIA_FORWARDER = TestnetConstants.CRE_FORWARDER;

    /// @dev `gasleft()` required before `setTargetDebt`. The timelock may raise
    /// the floor. It cannot be set under this default.
    uint256 public constant DEFAULT_MIN_GAS = 500_000;
    uint256 public constant MAX_MIN_GAS = 2_000_000;
    uint64 public constant DEFAULT_MAX_NONCE_GAP = 1000;
    uint64 public constant MAX_NONCE_GAP = 1_000_000;
    /// @dev Per-report delta cap, in bps of `totalAssets`. Equal to
    /// {BaseConstants.EPOCH_MOVE_BPS}, so this bound cannot be looser than the
    /// guard's 24h budget. The timelock may tighten it. Raising it is a loosening.
    uint256 public constant DEFAULT_MAX_DELTA_BPS = BaseConstants.EPOCH_MOVE_BPS;
    uint256 public constant MAX_DELTA_BPS = BaseConstants.EPOCH_MOVE_BPS;
    /// @dev Default sequencer grace after the feed reports the sequencer back
    /// up. Matches {BaseConstants.SEQUENCER_GRACE} and the Chainlink L2
    /// sequencer example (3600s). Constructor value 0 selects this default.
    uint256 public constant DEFAULT_SEQUENCER_GRACE = BaseConstants.SEQUENCER_GRACE;

    uint256 internal constant LOCAL = 31337;

    bytes32 public constant PLACEHOLDER_KEEPER_WORKFLOW_ID = keccak256("veriyield.cre.keeper.placeholder");
    bytes32 public constant PLACEHOLDER_RECEIVER_WORKFLOW_ID = keccak256("veriyield.cre.workflow.placeholder");
    bytes32 public constant PLACEHOLDER_REBALANCER_WORKFLOW_ID = keccak256("veriyield.cre.rebalancer.placeholder");
    address public constant PLACEHOLDER_WORKFLOW_OWNER = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    address public constant PLACEHOLDER_WORKFLOW_OWNER_B = 0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249;

    address public immutable VAULT;
    address public immutable STRATEGY;
    address public immutable GUARD;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;
    address public immutable PRICE_FEED;
    /// @dev Chainlink L2 Sequencer Uptime Feed. Constructor parameter. Base
    /// mainnet's documented proxy is {BaseConstants.SEQUENCER_FEED}
    /// (`0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`,
    /// https://docs.chain.link/data-feeds/l2-sequencer-feeds). This adapter
    /// currently deploys only on Base Sepolia or local, where that proxy has
    /// no code, so the testnet deploy passes the existing
    /// {TestnetSequencerBypass}. `address(0)` is rejected: the repo's
    /// testnet pattern is the bypass, not a skipped check.
    address public immutable SEQUENCER_FEED;
    /// @dev 1 = REAL uptime feed, 0 = NONE. NONE is accepted only on chains
    /// whose ChainConfig sequencer mode is NONE.
    uint8 public immutable SEQUENCER_MODE;
    /// @dev Seconds the sequencer must have been up after `startedAt`.
    uint256 public immutable SEQUENCER_GRACE_PERIOD;
    uint64 public immutable CHAIN_SELECTOR;

    mapping(address => bool) public isForwarder;
    mapping(bytes32 => bool) public allowedWorkflows;
    mapping(bytes32 => uint64) public workflowExpiry;

    uint64 public lastNonce;
    uint64 public highestSeenNonce;
    bool public paused;
    uint256 public minGas;
    uint64 public maxNonceGap;
    uint256 public maxDeltaBps;
    mapping(bytes32 => uint64) public workflowAddGeneration;
    mapping(bytes32 => uint64) public workflowExpiryGeneration;
    mapping(address => uint64) public forwarderGeneration;
    uint64 public nonceGapGeneration;
    uint64 public minGasGeneration;
    uint64 public maxDeltaGeneration;
    mapping(bytes32 => bool) internal looseningReady;

    event ReportAccepted(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, address indexed forwarder);
    event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason);
    event TargetDebtSet(
        bytes32 indexed workflowId, uint64 indexed nonce, address indexed strategy, uint256 targetDebt, uint256 maxLossBps
    );
    event ForwarderUpdated(address indexed forwarder, bool ok);
    event WorkflowUpdated(bytes32 indexed id, bytes10 name, address indexed owner, bool ok, uint64 expiry);
    event MinGasUpdated(uint256 floor);
    event NonceGapUpdated(uint64 gap);
    event MaxDeltaUpdated(uint256 bps);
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
    error FeedUnreadable();
    error FeedBadRound();
    error FeedStale();
    error FeedDepeg();
    error SequencerDown();
    error SequencerGracePeriod();
    error SequencerBadRound();
    error SequencerUnreadable();
    error StrategyMismatch();
    error StrategyInactive();
    error StrategyNotApproved();
    error VaultShutdown();
    error StrategyShutdown();
    error DeltaTooLarge();
    error GuardWouldRevert();
    error LossTooHigh();

    struct Init {
        address vault;
        address strategy;
        address guard;
        address guardianModule;
        address timelock;
        address priceFeed;
        address sequencerFeed;
        uint8 sequencerMode;
        uint256 sequencerGracePeriod;
        uint64 chainSelector;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
    }

    constructor(Init memory init, address[] memory forwarders) {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
        CreChain.profile();
        if (
            init.vault == address(0) || init.strategy == address(0) || init.guard == address(0)
                || init.guardianModule == address(0) || init.timelock == address(0) || init.priceFeed == address(0)
                || init.chainSelector == 0 || init.vault.code.length == 0
                || init.strategy.code.length == 0 || init.guard.code.length == 0 || init.guardianModule.code.length == 0
                || init.timelock.code.length == 0 || init.priceFeed.code.length == 0
        ) revert BadParams();
        CreChain.requireSelector(init.chainSelector);
        CreChain.requireSequencer(init.sequencerMode, init.sequencerFeed, init.sequencerGracePeriod);
        _rejectUnusableWorkflow(init.workflowId, init.workflowName, init.workflowOwner);
        VAULT = init.vault;
        STRATEGY = init.strategy;
        GUARD = init.guard;
        GUARDIAN_MODULE = init.guardianModule;
        TIMELOCK = init.timelock;
        PRICE_FEED = init.priceFeed;
        SEQUENCER_FEED = init.sequencerFeed;
        SEQUENCER_MODE = init.sequencerMode;
        SEQUENCER_GRACE_PERIOD =
            init.sequencerGracePeriod == 0 ? DEFAULT_SEQUENCER_GRACE : init.sequencerGracePeriod;
        CHAIN_SELECTOR = init.chainSelector;
        minGas = DEFAULT_MIN_GAS;
        maxNonceGap = DEFAULT_MAX_NONCE_GAP;
        maxDeltaBps = DEFAULT_MAX_DELTA_BPS;
        bytes10 encoded = encodeWorkflowName(init.workflowName);
        bytes32 key = workflowKey(init.workflowId, encoded, init.workflowOwner);
        allowedWorkflows[key] = true;
        emit WorkflowUpdated(init.workflowId, encoded, init.workflowOwner, true, 0);
        emit MinGasUpdated(DEFAULT_MIN_GAS);
        emit NonceGapUpdated(DEFAULT_MAX_NONCE_GAP);
        emit MaxDeltaUpdated(DEFAULT_MAX_DELTA_BPS);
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

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IReceiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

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
    /// Action 5 payload is `abi.encode(address strategy, uint256 targetDebt, uint256 maxLossBps)` (96 bytes).
    /// A discard returns without reverting. {NotForwarder}, {UnknownAction}, {BadPayload},
    /// and {InsufficientGas} revert. A guard revert is a discard: {lastNonce} stays put.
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
        if (action != ACTION_SET_TARGET_DEBT) revert UnknownAction();
        if (payload.length != 96) revert BadPayload();
        _requireSequencerUp();
        _dispatchDebt(workflowId, nonce, payload);
    }

    function _dispatchDebt(bytes32 workflowId, uint64 nonce, bytes memory payload) internal {
        (address strategy, uint256 targetDebt, uint256 lossBps) = abi.decode(payload, (address, uint256, uint256));
        bytes4 reason = _preflight(strategy, targetDebt, lossBps);
        if (reason != bytes4(0)) {
            emit ReportRejected(workflowId, nonce, ACTION_SET_TARGET_DEBT, reason);
            return;
        }
        _acceptDebt(workflowId, nonce, strategy, targetDebt, lossBps);
    }

    /// @notice Same checks {onReport} runs before the guard call. A zero
    /// selector means the report would be forwarded to {AllocatorGuard}.
    function previewSetTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps)
        external
        view
        returns (bytes4 reason)
    {
        _requireSequencerUp();
        return _preflight(strategy, targetDebt, maxLossBps);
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

    /// @notice Tighten or restore the per-report delta cap. Raising it is a loosening.
    function setMaxDeltaBps(uint256 bps) external {
        if (msg.sender != TIMELOCK) revert NotGovernor();
        if (bps == 0 || bps > MAX_DELTA_BPS) revert BadParams();
        if (bps > maxDeltaBps) {
            bytes32 op = keccak256(abi.encode("maxDelta", bps, maxDeltaGeneration));
            _consumeTwoKey(op);
            maxDeltaGeneration += 1;
        }
        maxDeltaBps = bps;
        emit MaxDeltaUpdated(bps);
    }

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

    function confirmMaxDeltaBps(uint256 bps) external {
        if (bps == 0 || bps > MAX_DELTA_BPS) revert BadParams();
        _arm(keccak256(abi.encode("maxDelta", bps, maxDeltaGeneration)));
    }

    function _acceptDebt(bytes32 workflowId, uint64 nonce, address strategy, uint256 targetDebt, uint256 maxLossBps)
        internal
    {
        if (!_setTargetDebt(strategy, targetDebt, maxLossBps)) {
            emit ReportRejected(workflowId, nonce, ACTION_SET_TARGET_DEBT, CallFailed.selector);
            return;
        }
        lastNonce = nonce;
        emit TargetDebtSet(workflowId, nonce, strategy, targetDebt, maxLossBps);
        emit ReportAccepted(workflowId, nonce, ACTION_SET_TARGET_DEBT, msg.sender);
    }

    /// @dev Extra bounds. None of these loosen AllocatorGuard. A non-zero
    /// selector is discarded and does not consume {lastNonce}.
    function _preflight(address strategy, uint256 targetDebt, uint256 maxLossBps) internal view returns (bytes4) {
        if (strategy != STRATEGY) return StrategyMismatch.selector;
        bytes4 feedReason = _feedReason();
        if (feedReason != bytes4(0)) return feedReason;
        bytes4 liveReason = _liveReason();
        if (liveReason != bytes4(0)) return liveReason;
        return _boundReason(targetDebt, maxLossBps);
    }

    function _liveReason() internal view returns (bytes4) {
        if (IYearnVault(VAULT).isShutdown()) return VaultShutdown.selector;
        if (IYearnVault(VAULT).strategies(STRATEGY).activation == 0) return StrategyInactive.selector;
        (bool shutOk, bytes memory shutData) = STRATEGY.staticcall(abi.encodeCall(IStrategyShutdown.isShutdown, ()));
        if (!shutOk || shutData.length < 32 || abi.decode(shutData, (bool))) return StrategyShutdown.selector;
        return bytes4(0);
    }

    function _boundReason(uint256 targetDebt, uint256 maxLossBps) internal view returns (bytes4) {
        (bool approved, uint256 capAbs, uint256 capBps, uint256 guardLoss) = IRebalancerGuard(GUARD).configs(STRATEGY);
        if (!approved) return StrategyNotApproved.selector;
        if (maxLossBps > guardLoss) return LossTooHigh.selector;
        uint256 current = IYearnVault(VAULT).strategies(STRATEGY).current_debt;
        if (targetDebt == current || targetDebt > capAbs) return GuardWouldRevert.selector;
        uint256 assets = IYearnVault(VAULT).totalAssets();
        if (targetDebt > (assets * capBps) / BaseConstants.BPS) return GuardWouldRevert.selector;
        uint256 delta = targetDebt > current ? targetDebt - current : current - targetDebt;
        if (assets == 0 || delta > (assets * maxDeltaBps) / BaseConstants.BPS) return DeltaTooLarge.selector;
        bytes4 idleReason = _idleReason(targetDebt, current, assets);
        if (idleReason != bytes4(0)) return idleReason;
        return _timingReason(delta, assets);
    }

    function _idleReason(uint256 targetDebt, uint256 current, uint256 assets) internal view returns (bytes4) {
        if (targetDebt <= current) return bytes4(0);
        uint256 increase = targetDebt - current;
        uint256 idle = IYearnVault(VAULT).totalIdle();
        if (increase > idle) return GuardWouldRevert.selector;
        if (idle - increase < (assets * IRebalancerGuard(GUARD).minIdleBps()) / BaseConstants.BPS) {
            return GuardWouldRevert.selector;
        }
        return bytes4(0);
    }

    function _timingReason(uint256 delta, uint256 assets) internal view returns (bytes4) {
        IRebalancerGuard guard = IRebalancerGuard(GUARD);
        uint256 moved = guard.movedThisEpoch();
        uint256 epochStart = guard.epochStart();
        if (block.timestamp >= epochStart + BaseConstants.EPOCH) moved = 0;
        if (delta + moved > (assets * guard.epochMoveBps()) / BaseConstants.BPS) return GuardWouldRevert.selector;
        uint256 last = guard.lastMove(STRATEGY);
        if (last != 0 && block.timestamp < last + guard.cooldown()) return GuardWouldRevert.selector;
        if (!guard.allocators(address(this))) return GuardWouldRevert.selector;
        return bytes4(0);
    }

    /// @dev Chainlink L2 sequencer uptime: answer 0 = up, 1 = down. Reverts
    /// rather than discarding so a down or recovering sequencer cannot be
    /// mistaken for a skipped report. Grace uses `startedAt`, matching
    /// {OracleDepositHook} and the Chainlink consumer example. A short
    /// max-age is not applied: this feed often updates only when status
    /// changes.
    function _requireSequencerUp() internal view {
        if (SEQUENCER_MODE == ChainConfig.SEQUENCER_NONE) return;
        if (SEQUENCER_FEED.code.length == 0) revert SequencerUnreadable();
        try IAggregatorV3(SEQUENCER_FEED).latestRoundData() returns (
            uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound
        ) {
            if (
                startedAt == 0 || startedAt > block.timestamp || updatedAt == 0 || updatedAt > block.timestamp
                    || answeredInRound < roundId
            ) revert SequencerBadRound();
            if (answer == 1) revert SequencerDown();
            if (answer != 0) revert SequencerBadRound();
            if (block.timestamp - startedAt <= SEQUENCER_GRACE_PERIOD) revert SequencerGracePeriod();
        } catch {
            revert SequencerUnreadable();
        }
    }

    function _feedReason() internal view returns (bytes4) {
        try IAggregatorV3(PRICE_FEED).latestRoundData() returns (
            uint80 roundId, int256 answer, uint256, uint256 updatedAt, uint80 answeredInRound
        ) {
            if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp || answeredInRound < roundId) {
                return FeedBadRound.selector;
            }
            if (block.timestamp - updatedAt > BaseConstants.STALENESS) return FeedStale.selector;
            if (uint256(answer) < BaseConstants.DEPEG_MIN || uint256(answer) > BaseConstants.DEPEG_MAX) {
                return FeedDepeg.selector;
            }
            return bytes4(0);
        } catch {
            return FeedUnreadable.selector;
        }
    }

    function _setTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps) internal returns (bool ok) {
        if (gasleft() < minGas) revert InsufficientGas();
        bytes memory data = abi.encodeCall(IRebalancerGuard.setTargetDebt, (strategy, targetDebt, maxLossBps));
        uint256 stipend = gasleft();
        uint256 len = data.length;
        address target = GUARD;
        assembly {
            ok := call(gas(), target, 0, add(data, 32), len, 0, 0)
        }
        if (!ok) {
            if (gasleft() <= stipend / 64) revert InsufficientGas();
            return false;
        }
        return true;
    }

    function _rejectUnusableWorkflow(bytes32 id, string memory workflowName, address workflowOwner) internal pure {
        if (id == bytes32(0) || workflowOwner == address(0) || !_hasWorkflowName(workflowName)) revert BadParams();
        if (workflowOwner == TestnetConstants.CRE_SIM_FORWARDER) revert SimForwarder();
        if (
            id == PLACEHOLDER_KEEPER_WORKFLOW_ID || id == PLACEHOLDER_RECEIVER_WORKFLOW_ID
                || id == PLACEHOLDER_REBALANCER_WORKFLOW_ID || workflowOwner == PLACEHOLDER_WORKFLOW_OWNER
                || workflowOwner == PLACEHOLDER_WORKFLOW_OWNER_B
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

    function _consumeTwoKey(bytes32 op) internal {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("twoKeyShutdown()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return;
        if (!looseningReady[op]) revert TwoKeyRequired();
        looseningReady[op] = false;
    }
}
