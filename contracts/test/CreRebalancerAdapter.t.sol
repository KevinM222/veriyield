// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {VeriYieldCreRebalancerAdapter} from "../src/VeriYieldCreRebalancerAdapter.sol";
import {IReceiver} from "../src/interfaces/IReceiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {CreSimGuard} from "../src/libraries/CreSimGuard.sol";
import {CreChain} from "../src/libraries/CreChain.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {CreGuardianStub} from "./CreReceiver.t.sol";

contract MockRebalanceVault {
    uint256 public totalAssets;
    uint256 public debt;
    uint256 public activation = 1;
    bool public shutdown;

    function set(uint256 assets, uint256 debt_) external {
        totalAssets = assets;
        debt = debt_;
    }

    function setActivation(uint256 value) external {
        activation = value;
    }

    function setShutdown(bool value) external {
        shutdown = value;
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    function totalIdle() external view returns (uint256) {
        return totalAssets - debt;
    }

    function strategies(address) external view returns (uint256, uint256, uint256, uint256) {
        return (activation, block.timestamp, debt, type(uint256).max);
    }

    function update_debt(address, uint256 target, uint256) external returns (uint256) {
        debt = target;
        return target;
    }
}

contract MockRebalanceStrategy {
    bool public shutdown;

    function setShutdown(bool value) external {
        shutdown = value;
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }
}

contract MockSequencerFeed {
    int256 public answer;
    uint256 public startedAt;
    uint256 public updatedAt;
    uint80 public roundId = 1;
    uint80 public answeredInRound = 1;
    bool public fail;

    function set(int256 answer_, uint256 startedAt_, uint256 updatedAt_) external {
        answer = answer_;
        startedAt = startedAt_;
        updatedAt = updatedAt_;
    }

    function setRound(uint80 roundId_, uint80 answered_) external {
        roundId = roundId_;
        answeredInRound = answered_;
    }

    function setFail(bool value) external {
        fail = value;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        if (fail) revert("sequencer");
        return (roundId, answer, startedAt, updatedAt, answeredInRound);
    }
}

contract MockUsdcFeed {
    int256 public answer = 100_000_000;
    uint256 public updatedAt;
    uint80 public roundId = 1;
    uint80 public answeredInRound = 1;
    bool public fail;

    function set(int256 answer_, uint256 updatedAt_) external {
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function setRound(uint80 roundId_, uint80 answered_) external {
        roundId = roundId_;
        answeredInRound = answered_;
    }

    function setFail(bool value) external {
        fail = value;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        if (fail) revert("feed");
        return (roundId, answer, updatedAt, updatedAt, answeredInRound);
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }
}

contract MockTwoKey {
    bool public twoKeyShutdown;

    function set(bool value) external {
        twoKeyShutdown = value;
    }
}

/// @notice Rebalancer-adapter checks against AllocatorGuard. No fork and no broadcast.
contract CreRebalancerAdapterTest is Test {
    bytes32 internal constant WORKFLOW_ID = keccak256("veriyield.cre.rebalancer.test");
    uint256 internal constant ASSETS = 100_000_000;
    address internal forwarder = makeAddr("forwarder");
    address internal owner = makeAddr("workflow-owner");
    address internal guardian = makeAddr("guardian");
    address internal timelock = makeAddr("timelock");

    MockRebalanceVault internal vault;
    MockRebalanceStrategy internal strategy;
    MockUsdcFeed internal feed;
    MockSequencerFeed internal sequencer;
    MockTwoKey internal twoKey;
    CreGuardianStub internal module;
    AllocatorGuard internal guard;
    VeriYieldCreRebalancerAdapter internal adapter;
    bytes10 internal name;

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.etch(timelock, hex"fe");
        vault = new MockRebalanceVault();
        vault.set(ASSETS, 0);
        strategy = new MockRebalanceStrategy();
        feed = new MockUsdcFeed();
        feed.set(100_000_000, block.timestamp);
        sequencer = new MockSequencerFeed();
        sequencer.set(0, block.timestamp - 2 hours, block.timestamp);
        twoKey = new MockTwoKey();
        module = new CreGuardianStub(guardian);
        guard = new AllocatorGuard(address(vault), address(twoKey), timelock, makeAddr("seed-allocator"), address(strategy));
        adapter = _newAdapter();
        name = adapter.encodeWorkflowName("veriyield-rebalancer");
        _addAllocator(address(adapter));
    }

    function _addAllocator(address who) internal {
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(address(twoKey));
        guard.confirmAllocator(who);
    }

    function test_nameEncodingAndInterface() public view {
        assertEq(adapter.ACTION_SET_TARGET_DEBT(), 5);
        assertTrue(adapter.supportsInterface(type(IReceiver).interfaceId));
        assertTrue(adapter.supportsInterface(type(IERC165).interfaceId));
        assertEq(adapter.GUARD(), address(guard));
        assertEq(adapter.STRATEGY(), address(strategy));
        assertEq(adapter.maxDeltaBps(), BaseConstants.EPOCH_MOVE_BPS);
        assertEq(adapter.SEQUENCER_FEED(), address(sequencer));
        assertEq(adapter.SEQUENCER_GRACE_PERIOD(), BaseConstants.SEQUENCER_GRACE);
        assertEq(address(adapter).balance, 0);
        assertLt(address(adapter).code.length, 24_576);
    }

    function test_setTargetDebtAndReplayDoesNotMoveTwice() public {
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 1);
        assertEq(vault.debt(), 10_000_000);

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 20_000_000, 0)));
        assertEq(adapter.lastNonce(), 1);
        assertEq(vault.debt(), 10_000_000, "replay must not allocate");
    }

    function test_guardRevertDoesNotConsumeNonce() public {
        vm.prank(timelock);
        guard.setAllocator(address(adapter), false);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);

        _addAllocator(address(adapter));
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 1);
        assertEq(vault.debt(), 10_000_000);
    }

    function test_staleFeedDepegAndBadRoundDiscard() public {
        feed.set(100_000_000, block.timestamp - BaseConstants.STALENESS - 1);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);

        feed.set(97_000_000, block.timestamp);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 2, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);

        feed.set(100_000_000, block.timestamp);
        feed.setRound(2, 1);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 3, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);
    }

    function test_inactiveShutdownWrongStrategyAndLossCapDiscard() public {
        vault.setActivation(0);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);

        vault.setActivation(1);
        vault.setShutdown(true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 2, _payload(address(strategy), 10_000_000, 0)));
        vault.setShutdown(false);

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 3, _payload(makeAddr("other"), 10_000_000, 0)));

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 4, _payload(address(strategy), 10_000_000, BaseConstants.MAX_LOSS_BPS + 1)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);
    }

    function test_guardCapsIdleFloorCooldownAndEpochStillBind() public {
        uint256 overCap = (ASSETS * BaseConstants.AAVE_CAP_BPS) / BaseConstants.BPS + 1;
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), overCap, 0)));
        assertEq(vault.debt(), 0);

        uint256 overIdle = ASSETS - ((ASSETS * BaseConstants.MIN_IDLE_BPS) / BaseConstants.BPS) + 1;
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 2, _payload(address(strategy), overIdle, 0)));
        assertEq(vault.debt(), 0);

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 3, _payload(address(strategy), 10_000_000, 0)));
        assertEq(vault.debt(), 10_000_000);

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 4, _payload(address(strategy), 11_000_000, 0)));
        assertEq(vault.debt(), 10_000_000, "cooldown");

        vm.warp(block.timestamp + BaseConstants.COOLDOWN);
        feed.set(100_000_000, block.timestamp);
        uint256 overEpoch = 10_000_000 + (ASSETS * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS;
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 5, _payload(address(strategy), overEpoch, 0)));
        assertEq(vault.debt(), 10_000_000, "epoch budget");
    }

    function test_maxDeltaRejectsAMoveTheGuardWouldAllow() public {
        vm.prank(timelock);
        adapter.setMaxDeltaBps(100);
        uint256 tooBig = (ASSETS * 100) / BaseConstants.BPS + 1;
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), tooBig, 0)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);
    }

    function test_otherActionsAndBadPayloadRevert() public {
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.UnknownAction.selector);
        adapter.onReport(_meta(), _report(3, 1, _payload(address(strategy), 10_000_000, 0)));

        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.BadPayload.selector);
        adapter.onReport(_meta(), _report(5, 1, ""));
        assertEq(adapter.lastNonce(), 0);
    }

    function test_wrongForwarderReverts() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreRebalancerAdapter.NotForwarder.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
    }

    function test_constructorRejectsPlaceholdersAndSimForwarder() public {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        VeriYieldCreRebalancerAdapter.Init memory init = _init();
        init.workflowId = adapter.PLACEHOLDER_REBALANCER_WORKFLOW_ID();
        vm.expectRevert(VeriYieldCreRebalancerAdapter.PlaceholderWorkflow.selector);
        new VeriYieldCreRebalancerAdapter(init, fw);

        init = _init();
        init.workflowName = "   ";
        vm.expectRevert(VeriYieldCreRebalancerAdapter.BadParams.selector);
        new VeriYieldCreRebalancerAdapter(init, fw);

        init = _init();
        init.workflowOwner = TestnetConstants.CRE_SIM_FORWARDER;
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SimForwarder.selector);
        new VeriYieldCreRebalancerAdapter(init, fw);

        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.expectRevert(VeriYieldCreRebalancerAdapter.MainnetBlocked.selector);
            new VeriYieldCreRebalancerAdapter(_init(), fw);
        }
        vm.chainId(31337);
    }

    function test_onReportRevertsOnEveryMainnetChainId() public {
        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.prank(forwarder);
            vm.expectRevert(VeriYieldCreRebalancerAdapter.MainnetBlocked.selector);
            adapter.onReport(_meta(), _report(5, 1, abi.encode(address(strategy), uint256(0), uint256(0))));
        }
        vm.chainId(31337);
    }

    function test_constructorRejectsEmptyForwarders() public {
        address[] memory none = new address[](0);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.EmptyForwarders.selector);
        new VeriYieldCreRebalancerAdapter(_init(), none);
    }

    function test_constructorRejectsZeroSequencerFeed() public {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        VeriYieldCreRebalancerAdapter.Init memory init = _init();
        init.sequencerFeed = address(0);
        vm.expectRevert(CreChain.BadSequencerMode.selector);
        new VeriYieldCreRebalancerAdapter(init, fw);
    }

    function test_sequencerDownReverts() public {
        sequencer.set(1, block.timestamp - 2 hours, block.timestamp);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerDown.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerDown.selector);
        adapter.previewSetTargetDebt(address(strategy), 10_000_000, 0);
    }

    function test_sequencerInsideGracePeriodReverts() public {
        sequencer.set(0, block.timestamp - BaseConstants.SEQUENCER_GRACE, block.timestamp);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerGracePeriod.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);
    }

    function test_sequencerAfterGracePeriodPasses() public {
        sequencer.set(0, block.timestamp - BaseConstants.SEQUENCER_GRACE - 1, block.timestamp);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 1);
        assertEq(vault.debt(), 10_000_000);
    }

    function test_sequencerStaleOrInvalidRoundReverts() public {
        sequencer.set(0, 0, block.timestamp);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerBadRound.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));

        sequencer.set(0, block.timestamp - 2 hours, 0);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerBadRound.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));

        sequencer.set(0, block.timestamp - 2 hours, block.timestamp + 1);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerBadRound.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));

        sequencer.set(2, block.timestamp - 2 hours, block.timestamp);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerBadRound.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));

        sequencer.set(0, block.timestamp - 2 hours, block.timestamp);
        sequencer.setRound(2, 1);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerBadRound.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));

        sequencer.setRound(1, 1);
        sequencer.setFail(true);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreRebalancerAdapter.SequencerUnreadable.selector);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), 10_000_000, 0)));
        assertEq(adapter.lastNonce(), 0);
        assertEq(vault.debt(), 0);
    }

    function test_simForwarderProbeIsCheapAndFalse() public view {
        CreSimGuard.rejectSimReceiver(address(adapter));
        assertFalse(adapter.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));
    }

    function test_previewMatchesASuccessfulMove() public view {
        assertEq(adapter.previewSetTargetDebt(address(strategy), 10_000_000, 0), bytes4(0));
        assertEq(
            adapter.previewSetTargetDebt(address(strategy), 10_000_000, BaseConstants.MAX_LOSS_BPS + 1),
            VeriYieldCreRebalancerAdapter.LossTooHigh.selector
        );
    }

    function testFuzz_acceptedMoveStaysInsideGuardLimits(uint256 target) public {
        target = bound(target, 1, ASSETS);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(5, 1, _payload(address(strategy), target, 0)));
        uint256 debt = vault.debt();
        if (adapter.lastNonce() == 1) {
            assertEq(debt, target);
            assertLe(debt, (ASSETS * BaseConstants.AAVE_CAP_BPS) / BaseConstants.BPS);
            assertLe(debt, BaseConstants.AAVE_CAP_ABS);
            assertGe(vault.totalIdle(), (ASSETS * BaseConstants.MIN_IDLE_BPS) / BaseConstants.BPS);
            assertLe(debt, (ASSETS * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS);
        } else {
            assertEq(debt, 0);
        }
    }

    function _newAdapter() internal returns (VeriYieldCreRebalancerAdapter) {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        return new VeriYieldCreRebalancerAdapter(_init(), fw);
    }

    function _init() internal view returns (VeriYieldCreRebalancerAdapter.Init memory) {
        return VeriYieldCreRebalancerAdapter.Init({
            vault: address(vault),
            strategy: address(strategy),
            guard: address(guard),
            guardianModule: address(module),
            timelock: timelock,
            priceFeed: address(feed),
            sequencerFeed: address(sequencer),
            sequencerMode: 1,
            sequencerGracePeriod: 0,
            chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
            workflowId: WORKFLOW_ID,
            workflowName: "veriyield-rebalancer",
            workflowOwner: owner
        });
    }

    function _payload(address strategy_, uint256 target, uint256 loss) internal pure returns (bytes memory) {
        return abi.encode(strategy_, target, loss);
    }

    function _report(uint8 action, uint64 nonce, bytes memory payload) internal view returns (bytes memory) {
        return abi.encode(
            action, nonce, uint64(block.timestamp + 1 hours), TestnetConstants.CRE_CHAIN_SELECTOR, address(adapter), payload
        );
    }

    function _meta() internal view returns (bytes memory) {
        return abi.encodePacked(WORKFLOW_ID, name, owner, bytes2(uint16(7)));
    }
}

contract CreRebalancerAdapterHandler is Test {
    MockRebalanceVault public vault;
    VeriYieldCreRebalancerAdapter public adapter;
    MockRebalanceStrategy public strategy;
    address public forwarder;
    bytes32 public workflowId;
    bytes10 public workflowName;
    address public owner;
    uint64 public nonce;

    constructor(
        MockRebalanceVault vault_,
        VeriYieldCreRebalancerAdapter adapter_,
        MockRebalanceStrategy strategy_,
        address forwarder_,
        bytes32 workflowId_,
        bytes10 workflowName_,
        address owner_
    ) {
        vault = vault_;
        adapter = adapter_;
        strategy = strategy_;
        forwarder = forwarder_;
        workflowId = workflowId_;
        workflowName = workflowName_;
        owner = owner_;
    }

    function submit(uint256 target) external {
        target = bound(target, 0, vault.totalAssets());
        nonce += 1;
        vm.warp(block.timestamp + BaseConstants.COOLDOWN);
        bytes memory payload = abi.encode(address(strategy), target, uint256(0));
        bytes memory report = abi.encode(
            uint8(5),
            nonce,
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(adapter),
            payload
        );
        bytes memory metadata = abi.encodePacked(workflowId, workflowName, owner, bytes2(uint16(7)));
        vm.prank(forwarder);
        adapter.onReport(metadata, report);
    }
}

contract CreRebalancerGuardInvariantTest is Test {
    uint256 internal constant ASSETS = 100_000_000;
    MockRebalanceVault internal vault;
    AllocatorGuard internal guard;
    VeriYieldCreRebalancerAdapter internal adapter;
    CreRebalancerAdapterHandler internal handler;

    function setUp() public {
        vm.warp(1_700_000_000);
        address timelock = makeAddr("timelock");
        vm.etch(timelock, hex"fe");
        vault = new MockRebalanceVault();
        vault.set(ASSETS, 0);
        MockRebalanceStrategy strategy = new MockRebalanceStrategy();
        MockUsdcFeed feed = new MockUsdcFeed();
        feed.set(100_000_000, block.timestamp);
        MockSequencerFeed sequencer = new MockSequencerFeed();
        sequencer.set(0, block.timestamp - 2 hours, block.timestamp);
        MockTwoKey twoKey = new MockTwoKey();
        CreGuardianStub module = new CreGuardianStub(makeAddr("guardian"));
        guard = new AllocatorGuard(address(vault), address(twoKey), timelock, makeAddr("seed-allocator"), address(strategy));
        address forwarder = makeAddr("forwarder");
        address owner = makeAddr("workflow-owner");
        bytes32 workflowId = keccak256("veriyield.cre.rebalancer.invariant");
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        adapter = new VeriYieldCreRebalancerAdapter(
            VeriYieldCreRebalancerAdapter.Init({
                vault: address(vault),
                strategy: address(strategy),
                guard: address(guard),
                guardianModule: address(module),
                timelock: timelock,
                priceFeed: address(feed),
                sequencerFeed: address(sequencer),
                sequencerMode: 1,
                sequencerGracePeriod: 0,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: workflowId,
                workflowName: "veriyield-rebalancer",
                workflowOwner: owner
            }),
            fw
        );
        vm.prank(timelock);
        guard.proposeAllocator(address(adapter));
        vm.prank(address(twoKey));
        guard.confirmAllocator(address(adapter));
        handler = new CreRebalancerAdapterHandler(
            vault, adapter, strategy, forwarder, workflowId, adapter.encodeWorkflowName("veriyield-rebalancer"), owner
        );
        targetContract(address(handler));
    }

    function invariant_debtNeverExceedsGuardCaps() public view {
        uint256 debt = vault.debt();
        uint256 assets = vault.totalAssets();
        assertLe(debt, BaseConstants.AAVE_CAP_ABS);
        assertLe(debt, (assets * BaseConstants.AAVE_CAP_BPS) / BaseConstants.BPS);
        assertGe(vault.totalIdle(), (assets * BaseConstants.MIN_IDLE_BPS) / BaseConstants.BPS);
        assertLe(guard.movedThisEpoch(), (assets * BaseConstants.EPOCH_MOVE_BPS) / BaseConstants.BPS);
        assertTrue(guard.allocators(address(adapter)));
        assertEq(address(adapter).balance, 0);
    }
}
