// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {IReceiver} from "../src/interfaces/IReceiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {CreSimThrowaway} from "../src/CreSimThrowaway.sol";
import {DeployCreSimReceiver} from "../script/DeployCreSimReceiver.s.sol";

contract MockCreBook {
    uint256 public trades;
    uint256 public flats;
    bytes32 public lastIntent;
    bool public fail;

    function setFail(bool value) external {
        fail = value;
    }

    function executeTrade(
        bytes32 intentId,
        address,
        address,
        uint256 amountIn,
        uint256,
        uint24,
        uint256
    ) external returns (uint256) {
        if (fail) revert("guard");
        trades++;
        lastIntent = intentId;
        return amountIn;
    }

    function flattenToUSDC(bytes32 intentId, address, uint256 minUsdcOut, uint24, uint256) external returns (uint256) {
        if (fail) revert("guard");
        flats++;
        lastIntent = intentId;
        return minUsdcOut;
    }
}

contract MockCreGuard {
    address public strategy;
    uint256 public target;
    uint256 public loss;
    bool public fail;

    function setFail(bool value) external {
        fail = value;
    }

    function setTargetDebt(address strategy_, uint256 target_, uint256 loss_) external {
        if (fail) revert("cap");
        strategy = strategy_;
        target = target_;
        loss = loss_;
    }
}

contract CreGuardianStub {
    bool public twoKeyShutdown;
    address public guardian;

    constructor(address guardian_) {
        guardian = guardian_;
    }

    function setTwoKey(bool value) external {
        twoKeyShutdown = value;
    }

    function requiresLooseningConfirm() external pure virtual returns (bool) {
        return false;
    }
}

/// @notice CRE receiver checks. No fork and no broadcast.
contract CreReceiverTest is Test {
    bytes32 internal constant WORKFLOW_ID = keccak256("veriyield.cre.test");
    address internal forwarder = makeAddr("forwarder");
    address internal owner = makeAddr("workflow-owner");
    address internal guardian = makeAddr("guardian");
    address internal timelock = makeAddr("timelock");

    MockCreBook internal book;
    MockCreGuard internal guard;
    CreGuardianStub internal module;
    VeriYieldCreReceiver internal receiver;
    bytes10 internal name;

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.etch(timelock, hex"fe");
        book = new MockCreBook();
        guard = new MockCreGuard();
        module = new CreGuardianStub(guardian);
        address[] memory forwarders = new address[](1);
        forwarders[0] = forwarder;
        receiver = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(module),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            forwarders
        );
        name = receiver.encodeWorkflowName("my_workflow");
    }

    function test_workflowNameMatchesTheChainlinkExample() public view {
        assertEq(name, bytes10(hex"62373666336165316465"));
        assertTrue(receiver.supportsInterface(type(IReceiver).interfaceId));
        assertTrue(receiver.supportsInterface(type(IERC165).interfaceId));
        assertEq(address(receiver).balance, 0);
    }

    function test_tradeFlattenAndAllocationUseTheLockedCalls() public {
        bytes32 intent = keccak256("intent");
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(intent, 1_000e6)));
        assertEq(receiver.lastNonce(), 1);
        assertEq(book.trades(), 1);
        assertEq(book.lastIntent(), intent);

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(2, 2, _flatten(intent)));
        assertEq(receiver.lastNonce(), 2);
        assertEq(book.flats(), 1);

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(3, 3, abi.encode(address(book), uint256(50e6), uint256(10))));
        assertEq(guard.target(), 50e6);
        assertEq(guard.loss(), 10);
        assertEq(guard.strategy(), address(book));
        assertEq(address(receiver).balance, 0);
    }

    function test_wrongForwarderReverts() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreReceiver.NotForwarder.selector);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("a"), 1)));
    }

    function test_badMetadataWorkflowReplayExpiryAndUnknownAction() public {
        vm.prank(forwarder);
        receiver.onReport(hex"01", _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);

        vm.prank(forwarder);
        receiver.onReport(_metaWith(keccak256("other"), name, owner), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);

        vm.prank(forwarder);
        receiver.onReport(abi.encodePacked(WORKFLOW_ID, name, owner), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("a"), 1)));
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("b"), 1)));
        assertEq(receiver.lastNonce(), 1);

        bytes memory soon = abi.encode(
            uint8(1),
            uint64(5),
            uint64(block.timestamp + 30 minutes),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(receiver),
            _trade(bytes32("d"), 1)
        );
        vm.warp(block.timestamp + 2 hours);
        vm.prank(forwarder);
        receiver.onReport(_meta(), soon);
        assertEq(receiver.lastNonce(), 1);

        vm.warp(1_700_000_000);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreReceiver.UnknownAction.selector);
        receiver.onReport(
            _meta(),
            abi.encode(
                uint8(9),
                uint64(5),
                uint64(block.timestamp + 1 hours),
                TestnetConstants.CRE_CHAIN_SELECTOR,
                address(receiver),
                bytes("")
            )
        );
    }

    function test_strategyRevertDoesNotConsumeTheNonce() public {
        book.setFail(true);
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);
        book.setFail(false);
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 1);
    }

    function test_pauseAndListChanges() public {
        vm.prank(guardian);
        receiver.pause();
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);
        vm.prank(timelock);
        receiver.unpause();

        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        receiver.setForwarder(makeAddr("next"), true);
        module.setTwoKey(true);
        vm.prank(timelock);
        receiver.setForwarder(makeAddr("next"), true);
        assertTrue(receiver.isForwarder(makeAddr("next")));
        vm.prank(timelock);
        receiver.setForwarder(makeAddr("next"), false);
        assertFalse(receiver.isForwarder(makeAddr("next")));

        vm.deal(address(this), 1);
        (bool paid,) = address(receiver).call{value: 1}("");
        assertFalse(paid);
        assertEq(address(receiver).balance, 0);
    }

    function testFuzz_strangerIsNeverAForwarder(address caller, bytes calldata meta, bytes calldata report) public {
        vm.assume(caller != forwarder);
        vm.prank(caller);
        vm.expectRevert(VeriYieldCreReceiver.NotForwarder.selector);
        receiver.onReport(meta, report);
        assertEq(receiver.lastNonce(), 0);
        assertEq(address(receiver).balance, 0);
    }

    function testFuzz_wrongLengthMetadataDoesNotAdvance(uint16 lenSeed) public {
        uint256 len = bound(lenSeed, 0, 300);
        vm.assume(len != 64);
        vm.prank(forwarder);
        receiver.onReport(new bytes(len), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);
    }

    function testFuzz_replayAndExpiryStayPut(uint64 nonce, uint64 expiry, uint8 action) public {
        nonce = uint64(bound(nonce, 0, 1));
        expiry = uint64(bound(expiry, 0, uint64(block.timestamp - 1)));
        action = uint8(bound(action, 1, 3));
        vm.prank(forwarder);
        receiver.onReport(
            _meta(),
            abi.encode(action, nonce, expiry, TestnetConstants.CRE_CHAIN_SELECTOR, address(receiver), _payload(action))
        );
        assertEq(receiver.lastNonce(), 0);
    }

    function testFuzz_garbageReportRevertsOrStaysAtZero(bytes calldata report) public {
        vm.prank(forwarder);
        try receiver.onReport(_meta(), report) {
            assertEq(receiver.lastNonce(), 0);
        } catch {
            assertEq(receiver.lastNonce(), 0);
        }
        assertEq(address(receiver).balance, 0);
    }

    function test_nonceGapRejectsABrickAndResetIsTimelockOnly() public {
        bytes memory trade = _trade(bytes32("gap"), 1);
        uint64 gap = receiver.maxNonceGap();
        assertEq(gap, 1000);

        vm.expectEmit(true, true, false, true, address(receiver));
        emit VeriYieldCreReceiver.ReportRejected(
            WORKFLOW_ID, type(uint64).max, 1, VeriYieldCreReceiver.NonceGap.selector
        );
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, type(uint64).max, trade));
        assertEq(receiver.lastNonce(), 0);
        assertEq(receiver.highestSeenNonce(), 0);
        assertEq(book.trades(), 0);

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, gap, trade));
        assertEq(receiver.lastNonce(), gap);
        assertEq(book.trades(), 1);

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, uint64(gap + gap + 1), trade));
        assertEq(receiver.lastNonce(), gap);
        assertEq(book.trades(), 1);

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, uint64(gap + gap), trade));
        assertEq(receiver.lastNonce(), uint64(gap + gap));
        assertEq(book.trades(), 2);

        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreReceiver.NotGovernor.selector);
        receiver.resetNonce(uint64(gap + gap + 1));
        vm.prank(guardian);
        vm.expectRevert(VeriYieldCreReceiver.NotGovernor.selector);
        receiver.resetNonce(uint64(gap + gap + 1));
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.ResetNotForward.selector);
        receiver.resetNonce(uint64(gap + gap));
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.ResetNotForward.selector);
        receiver.resetNonce(5);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.NonceGap.selector);
        receiver.resetNonce(type(uint64).max);
        vm.prank(timelock);
        receiver.resetNonce(uint64(gap + gap + 1));
        assertEq(receiver.lastNonce(), uint64(gap + gap + 1));

        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, uint64(gap + gap + 2), trade));
        assertEq(receiver.lastNonce(), uint64(gap + gap + 2));
        assertEq(book.trades(), 3);

        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreReceiver.NotGovernor.selector);
        receiver.setMaxNonceGap(2);
        vm.prank(timelock);
        receiver.setMaxNonceGap(2);
        assertEq(receiver.maxNonceGap(), 2);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        receiver.setMaxNonceGap(1000);
        module.setTwoKey(true);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.BadParams.selector);
        receiver.setMaxNonceGap(1_000_001);
    }

    function test_discardedAuthenticatedReportsDoNotLockTheReceiver() public {
        bytes memory trade = _trade(bytes32("seen"), 1);
        vm.prank(forwarder);
        receiver.onReport(_metaWith(keccak256("nope"), name, owner), _report(1, 50, trade));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreReceiver.NotForwarder.selector);
        receiver.onReport(_meta(), _report(1, 50, trade));
        assertEq(receiver.highestSeenNonce(), 0);
        assertEq(receiver.lastNonce(), 0);

        book.setFail(true);
        for (uint256 i = 1; i <= 1500; ++i) {
            vm.prank(forwarder);
            receiver.onReport(_meta(), _report(1, uint64(i), trade));
        }
        assertEq(receiver.lastNonce(), 0);
        assertEq(receiver.highestSeenNonce(), 1500);
        assertEq(book.trades(), 0);

        book.setFail(false);
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1501, trade));
        assertEq(receiver.lastNonce(), 1501);
        assertEq(book.trades(), 1);
        assertEq(receiver.highestSeenNonce(), 1501);
    }

    function test_expiredWorkflowTupleIsDiscardedDuringRollover() public {
        bytes32 nextId = keccak256("rollover");
        module.setTwoKey(true);
        vm.prank(timelock);
        receiver.setWorkflow(nextId, "my_workflow", owner, true, 0);
        uint64 exp = uint64(block.timestamp + 1 hours);
        vm.prank(timelock);
        receiver.setWorkflow(WORKFLOW_ID, "my_workflow", owner, true, exp);
        assertEq(receiver.workflowExpiry(receiver.workflowKey(WORKFLOW_ID, name, owner)), exp);

        vm.warp(uint256(exp) + 1);
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 1, _trade(bytes32("old"), 1)));
        assertEq(receiver.lastNonce(), 0);
        assertEq(receiver.highestSeenNonce(), 0);
        assertEq(book.trades(), 0);

        vm.prank(forwarder);
        receiver.onReport(_metaWith(nextId, name, owner), _report(1, 1, _trade(bytes32("new"), 1)));
        assertEq(receiver.lastNonce(), 1);
        assertEq(book.trades(), 1);
    }

    function test_wiredReceiverRejectsTheSimForwarder() public {
        address sim = TestnetConstants.CRE_SIM_FORWARDER;
        address[] memory fw = new address[](1);
        fw[0] = sim;
        vm.expectRevert(VeriYieldCreReceiver.SimForwarder.selector);
        new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(module),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            fw
        );
        module.setTwoKey(true);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.SimForwarder.selector);
        receiver.setForwarder(sim, true);
        assertFalse(receiver.isForwarder(sim));
    }

    function test_wrongChainAndWrongReceiverAreDiscarded() public {
        bytes memory trade = _trade(bytes32("a"), 1);
        vm.prank(forwarder);
        receiver.onReport(
            _meta(),
            abi.encode(uint8(1), uint64(4), uint64(block.timestamp + 1 hours), uint64(1), address(receiver), trade)
        );
        vm.prank(forwarder);
        receiver.onReport(
            _meta(),
            abi.encode(
                uint8(1),
                uint64(4),
                uint64(block.timestamp + 1 hours),
                TestnetConstants.CRE_CHAIN_SELECTOR,
                makeAddr("other-receiver"),
                trade
            )
        );
        assertEq(receiver.lastNonce(), 0);
        assertEq(receiver.highestSeenNonce(), 0);
        assertEq(book.trades(), 0);
        vm.prank(forwarder);
        receiver.onReport(_meta(), _report(1, 4, trade));
        assertEq(receiver.highestSeenNonce(), 4);
        assertEq(receiver.lastNonce(), 4);
        assertEq(book.trades(), 1);
    }

    function test_workflowTupleRollover() public {
        assertTrue(receiver.allowedWorkflows(receiver.workflowKey(WORKFLOW_ID, name, owner)));
        bytes32 nextId = keccak256("next-workflow");
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        receiver.setWorkflow(nextId, "my_workflow", owner, true, 0);
        module.setTwoKey(true);
        vm.prank(timelock);
        receiver.setWorkflow(nextId, "my_workflow", owner, true, 0);
        assertTrue(receiver.allowedWorkflows(receiver.workflowKey(WORKFLOW_ID, name, owner)));
        assertTrue(receiver.allowedWorkflows(receiver.workflowKey(nextId, name, owner)));

        vm.prank(forwarder);
        receiver.onReport(_metaWith(nextId, name, owner), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(book.trades(), 1);

        vm.prank(forwarder);
        receiver.onReport(_metaWith(WORKFLOW_ID, name, makeAddr("other-owner")), _report(1, 2, _trade(bytes32("b"), 1)));
        assertEq(book.trades(), 1);

        vm.prank(timelock);
        receiver.setWorkflow(WORKFLOW_ID, "my_workflow", owner, false, 0);
        assertFalse(receiver.allowedWorkflows(receiver.workflowKey(WORKFLOW_ID, name, owner)));
        assertTrue(receiver.allowedWorkflows(receiver.workflowKey(nextId, name, owner)));
    }

    function test_gasFloorRevertsAndAStarvedCallDoesNotStick() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreReceiver.NotGovernor.selector);
        receiver.setMinGas(600_000);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.BadParams.selector);
        receiver.setMinGas(2_000_001);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.BadParams.selector);
        receiver.setMinGas(499_999);
        vm.prank(timelock);
        receiver.setMinGas(800_000);
        assertEq(receiver.minGas(), 800_000);
        uint256 floor = receiver.DEFAULT_MIN_GAS();
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        receiver.setMinGas(floor);
        module.setTwoKey(true);
        vm.prank(timelock);
        receiver.setMinGas(floor);

        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreReceiver.InsufficientGas.selector);
        receiver.onReport{gas: 400_000}(_meta(), _report(1, 1, _trade(bytes32("a"), 1)));
        assertEq(receiver.lastNonce(), 0);
        assertEq(book.trades(), 0);

        CreGasHog hog = new CreGasHog();
        address[] memory forwarders = new address[](1);
        forwarders[0] = forwarder;
        VeriYieldCreReceiver hungry = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(hog),
                guard: address(guard),
                guardianModule: address(module),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            forwarders
        );
        bytes memory meta = abi.encodePacked(WORKFLOW_ID, name, owner, bytes2(uint16(1)));
        bytes memory report = abi.encode(
            uint8(1),
            uint64(1),
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(hungry),
            _trade(bytes32("g"), 1)
        );
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreReceiver.InsufficientGas.selector);
        hungry.onReport{gas: 800_000}(meta, report);
        assertEq(hungry.lastNonce(), 0);
        vm.prank(forwarder);
        hungry.onReport(meta, report);
        assertEq(hungry.lastNonce(), 1);
    }

    function test_simReceiverIsUnwired() public {
        DeployCreSimReceiver script = new DeployCreSimReceiver();
        CreSimThrowaway sim = CreSimThrowaway(payable(script.deploy()));
        assertTrue(sim.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));
        assertFalse(sim.isForwarder(TestnetConstants.CRE_FORWARDER));
        assertEq(address(sim).balance, 0);
        assertFalse(sim.isForwarder(forwarder));
    }

    function test_constructorRejectsACodelessStrategy() public {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        vm.expectRevert(VeriYieldCreReceiver.BadParams.selector);
        new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(0x1),
                guard: address(guard),
                guardianModule: address(module),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            fw
        );
        vm.expectRevert(VeriYieldCreReceiver.BadParams.selector);
        new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(0x3),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            fw
        );
        vm.expectRevert(VeriYieldCreReceiver.BadParams.selector);
        new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(module),
                timelock: address(0x4),
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            fw
        );
    }

    function test_workflowAddConfirmationIsBoundAndConsumed() public {
        ConfirmingGuardian gate = new ConfirmingGuardian(guardian);
        gate.setTwoKey(true);
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        VeriYieldCreReceiver gated = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(gate),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            fw
        );
        bytes32 id = keccak256("confirm-me");
        vm.prank(guardian);
        gated.confirmWorkflowAdd(id, "my_workflow", owner, 50);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);

        vm.prank(guardian);
        gated.confirmWorkflowAdd(id, "my_workflow", owner, 0);
        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);
        assertTrue(gated.allowedWorkflows(gated.workflowKey(id, name, owner)));

        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, false, 0);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);

        vm.prank(guardian);
        gated.confirmWorkflowAdd(id, "my_workflow", owner, 0);
        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);
        assertTrue(gated.allowedWorkflows(gated.workflowKey(id, name, owner)));
    }

    function test_eachLooseningConfirmationIsSpent() public {
        ConfirmingGuardian gate = new ConfirmingGuardian(guardian);
        gate.setTwoKey(true);
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        VeriYieldCreReceiver gated = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(gate),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "my_workflow",
                workflowOwner: owner
            }),
            fw
        );
        bytes32 id = keccak256("expiry-tuple");
        uint64 far = uint64(block.timestamp + 10 days);
        vm.prank(guardian);
        gated.confirmWorkflowAdd(id, "my_workflow", owner, far);
        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, true, far);

        vm.prank(guardian);
        gated.confirmWorkflowExpiry(id, "my_workflow", owner, 0);
        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);
        uint64 near = uint64(block.timestamp + 1 hours);
        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, true, near);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);
        vm.prank(guardian);
        gated.confirmWorkflowExpiry(id, "my_workflow", owner, 0);
        vm.prank(timelock);
        gated.setWorkflow(id, "my_workflow", owner, true, 0);

        address next = makeAddr("next-forwarder");
        vm.prank(guardian);
        gated.confirmForwarder(next);
        vm.prank(timelock);
        gated.setForwarder(next, true);
        vm.prank(timelock);
        gated.setForwarder(next, false);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        gated.setForwarder(next, true);

        vm.prank(guardian);
        gated.confirmMaxNonceGap(2_000);
        vm.prank(timelock);
        gated.setMaxNonceGap(2_000);
        vm.prank(timelock);
        gated.setMaxNonceGap(1_000);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        gated.setMaxNonceGap(2_000);

        vm.prank(timelock);
        gated.setMinGas(800_000);
        vm.prank(guardian);
        gated.confirmMinGas(500_000);
        vm.prank(timelock);
        gated.setMinGas(500_000);
        vm.prank(timelock);
        gated.setMinGas(800_000);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.TwoKeyRequired.selector);
        gated.setMinGas(500_000);

        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreReceiver.NotGuardian.selector);
        gated.confirmForwarder(next);
    }

    function test_constructorRejectsPlaceholdersAndEmptyForwarders() public {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        VeriYieldCreReceiver.Init memory init = VeriYieldCreReceiver.Init({
            strategy: address(book),
            guard: address(guard),
            guardianModule: address(module),
            timelock: timelock,
            chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
            workflowId: receiver.PLACEHOLDER_RECEIVER_WORKFLOW_ID(),
            workflowName: "my_workflow",
            workflowOwner: owner
        });
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        new VeriYieldCreReceiver(init, fw);

        init.workflowId = receiver.PLACEHOLDER_KEEPER_WORKFLOW_ID();
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        new VeriYieldCreReceiver(init, fw);

        init.workflowId = receiver.PLACEHOLDER_REBALANCER_WORKFLOW_ID();
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        new VeriYieldCreReceiver(init, fw);

        init.workflowId = WORKFLOW_ID;
        init.workflowOwner = receiver.PLACEHOLDER_WORKFLOW_OWNER();
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        new VeriYieldCreReceiver(init, fw);

        init.workflowOwner = receiver.PLACEHOLDER_WORKFLOW_OWNER_B();
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        new VeriYieldCreReceiver(init, fw);

        init.workflowOwner = owner;
        address[] memory none = new address[](0);
        vm.expectRevert(VeriYieldCreReceiver.EmptyForwarders.selector);
        new VeriYieldCreReceiver(init, none);
    }

    function test_setWorkflowRejectsPlaceholders() public {
        bytes32 placeholderId = receiver.PLACEHOLDER_RECEIVER_WORKFLOW_ID();
        address placeholderOwner = receiver.PLACEHOLDER_WORKFLOW_OWNER();
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        receiver.setWorkflow(placeholderId, "my_workflow", owner, true, 0);

        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        receiver.setWorkflow(WORKFLOW_ID, "my_workflow", placeholderOwner, true, 0);

        bytes32 rebalancerPlaceholder = receiver.PLACEHOLDER_REBALANCER_WORKFLOW_ID();
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreReceiver.PlaceholderWorkflow.selector);
        receiver.setWorkflow(rebalancerPlaceholder, "my_workflow", owner, true, 0);
    }

    function _report(uint8 action, uint64 nonce, bytes memory payload) internal view returns (bytes memory) {
        return abi.encode(
            action,
            nonce,
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(receiver),
            payload
        );
    }

    function _trade(bytes32 intentId, uint256 amount) internal view returns (bytes memory) {
        return abi.encode(intentId, address(1), address(2), amount, uint256(0), uint24(500), block.timestamp + 1 hours);
    }

    function _flatten(bytes32 intentId) internal view returns (bytes memory) {
        return abi.encode(intentId, address(2), uint256(0), uint24(500), block.timestamp + 1 hours);
    }

    function _payload(uint8 action) internal view returns (bytes memory) {
        if (action == 1) return _trade(bytes32("z"), 1);
        if (action == 2) return _flatten(bytes32("z"));
        return abi.encode(address(book), uint256(1), uint256(1));
    }

    function _meta() internal view returns (bytes memory) {
        return _metaWith(WORKFLOW_ID, name, owner);
    }

    function _metaWith(bytes32 id, bytes10 workflowName, address workflowOwner) internal pure returns (bytes memory) {
        return abi.encodePacked(id, workflowName, workflowOwner, bytes2(uint16(7)));
    }
}

/// @dev Enough cold stores that an 800k `onReport` stipend dies inside the call.
contract ConfirmingGuardian is CreGuardianStub {
    mapping(bytes32 => bool) public operationConfirmed;

    constructor(address guardian_) CreGuardianStub(guardian_) {}

    function requiresLooseningConfirm() external pure override returns (bool) {
        return true;
    }

    function confirm(bytes32 op) external {
        operationConfirmed[op] = true;
    }
}

contract CreGasHog {
    uint256[80] internal slots;

    function executeTrade(bytes32, address, address, uint256, uint256, uint24, uint256) external returns (uint256) {
        for (uint256 i; i < 60; ++i) {
            slots[i] = i + 1;
        }
        return 1;
    }

    function flattenToUSDC(bytes32, address, uint256, uint24, uint256) external pure returns (uint256) {
        return 0;
    }
}
