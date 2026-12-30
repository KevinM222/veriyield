// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";
import {IReceiver} from "../src/interfaces/IReceiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {CreSimGuard} from "../src/libraries/CreSimGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {CreSimThrowaway} from "../src/CreSimThrowaway.sol";
import {DeployCreKeeperAdapter} from "../script/DeployCreKeeperAdapter.s.sol";
import {ConfirmingGuardian, CreGuardianStub} from "./CreReceiver.t.sol";

contract MockPokeKeeper {
    uint256 public pokes;
    bool public fail;
    bool public reported;
    bool public allocated;
    bool public shortReturn;
    address public lastCaller;

    function setFail(bool value) external {
        fail = value;
    }

    function setResult(bool reported_, bool allocated_) external {
        reported = reported_;
        allocated = allocated_;
    }

    function setShortReturn(bool value) external {
        shortReturn = value;
    }

    function poke() external returns (bool, bool) {
        pokes += 1;
        lastCaller = msg.sender;
        if (fail) revert("poke");
        if (shortReturn) {
            assembly {
                return(0, 0)
            }
        }
        return (reported, allocated);
    }

    function isForwarder(address) external pure returns (bool) {
        return false;
    }
}

contract GasHungryKeeper {
    uint256[40] internal slots;

    function poke() external returns (bool, bool) {
        for (uint256 i; i < 40; ++i) {
            slots[i] = i + 1;
        }
        return (true, true);
    }
}

/// @dev `isForwarder` burns more than {CreSimGuard.PROBE_GAS}. The probe fails closed.
contract ExpensiveForwarderProbe {
    function isForwarder(address) external view returns (bool) {
        uint256 start = gasleft();
        uint256 x = 1;
        while (start - gasleft() < 60_000) {
            x = uint256(keccak256(abi.encode(x)));
        }
        return x == 0;
    }
}

contract SimProbeHarness {
    function check(address who) external view {
        CreSimGuard.rejectSimReceiver(who);
    }
}

contract ContractGuardian {
    function armForwarder(VeriYieldCreKeeperAdapter adapter, address forwarder) external {
        adapter.confirmForwarder(forwarder);
    }

    function pause(VeriYieldCreKeeperAdapter adapter) external {
        adapter.pause();
    }
}

/// @notice Keeper-adapter checks. No fork and no broadcast.
contract CreKeeperAdapterTest is Test {
    bytes32 internal constant WORKFLOW_ID = keccak256("veriyield.cre.keeper.test");
    address internal forwarder = makeAddr("forwarder");
    address internal owner = makeAddr("workflow-owner");
    address internal guardian = makeAddr("guardian");
    address internal timelock = makeAddr("timelock");

    MockPokeKeeper internal keeper;
    CreGuardianStub internal module;
    VeriYieldCreKeeperAdapter internal adapter;
    bytes10 internal name;

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.etch(timelock, hex"fe");
        keeper = new MockPokeKeeper();
        module = new CreGuardianStub(guardian);
        adapter = _newAdapter(address(keeper), address(module), forwarder);
        name = adapter.encodeWorkflowName("veriyield-keeper");
    }

    function test_nameEncodingAndInterface() public view {
        assertEq(name, bytes10(hex"30383835353361616138"));
        assertEq(adapter.ACTION_POKE(), 4);
        assertTrue(adapter.supportsInterface(type(IReceiver).interfaceId));
        assertTrue(adapter.supportsInterface(type(IERC165).interfaceId));
        assertEq(adapter.KEEPER(), address(keeper));
        assertEq(address(adapter).balance, 0);
        assertEq(adapter.minGas(), adapter.DEFAULT_MIN_GAS());
        assertEq(adapter.DEFAULT_MIN_GAS(), 500_000);
        assertLt(address(adapter).code.length, 24_576);
    }

    function test_pokeEmptyPayloadAndReplayDoesNotPokeTwice() public {
        keeper.setResult(true, true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 1);
        assertEq(keeper.pokes(), 1);
        assertEq(keeper.lastCaller(), address(adapter));

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 1);
        assertEq(keeper.pokes(), 1, "replay must not poke");
    }

    function test_idlePokeReturnsWithoutRevertAndConsumesNonce() public {
        keeper.setResult(false, false);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 1);
        assertEq(adapter.highestSeenNonce(), 1);
        assertEq(keeper.pokes(), 1);

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(keeper.pokes(), 1);
        assertEq(address(adapter).balance, 0);
    }

    function test_partialPokeIsSuccess() public {
        keeper.setResult(false, true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 3, ""));
        assertEq(adapter.lastNonce(), 3);
        assertEq(keeper.pokes(), 1);
    }

    function test_failedPokeDoesNotConsumeNonceAndALaterNonceStillWorks() public {
        keeper.setFail(true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 1);
        // The keeper revert rolls its own counter back. The adapter still saw the failure.
        assertEq(keeper.pokes(), 0);

        keeper.setFail(false);
        keeper.setResult(true, false);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 1);
        assertEq(keeper.pokes(), 1);

        keeper.setFail(true);
        for (uint256 i = 2; i <= 1500; ++i) {
            vm.prank(forwarder);
            adapter.onReport(_meta(), _report(4, uint64(i), ""));
        }
        assertEq(adapter.lastNonce(), 1);
        assertEq(adapter.highestSeenNonce(), 1500);
        assertEq(keeper.pokes(), 1);

        keeper.setFail(false);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1501, ""));
        assertEq(adapter.lastNonce(), 1501);
        assertEq(keeper.pokes(), 2);
    }

    function test_shortReturnDoesNotConsumeNonce() public {
        keeper.setShortReturn(true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 0);
        assertEq(keeper.pokes(), 1);
        keeper.setShortReturn(false);
        keeper.setResult(true, true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 1);
    }

    function test_otherActionsAndNonEmptyPayloadRevert() public {
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.UnknownAction.selector);
        adapter.onReport(_meta(), _report(1, 1, ""));
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.UnknownAction.selector);
        adapter.onReport(_meta(), _report(2, 1, ""));
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.UnknownAction.selector);
        adapter.onReport(_meta(), _report(3, 1, ""));
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadPayload.selector);
        adapter.onReport(_meta(), _report(4, 1, abi.encode(uint256(1))));
        assertEq(keeper.pokes(), 0);
        assertEq(adapter.lastNonce(), 0);
    }

    function test_wrongForwarderRevertsAndStoresNothing() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotForwarder.selector);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(keeper.pokes(), 0);
        assertEq(adapter.highestSeenNonce(), 0);
    }

    function test_metadataWorkflowExpiryChainAndReceiver() public {
        vm.prank(forwarder);
        adapter.onReport(hex"01", _report(4, 1, ""));
        vm.prank(forwarder);
        adapter.onReport(_metaWith(keccak256("other"), name, owner), _report(4, 1, ""));
        vm.prank(forwarder);
        adapter.onReport(
            _meta(),
            abi.encode(uint8(4), uint64(4), uint64(block.timestamp + 1 hours), uint64(1), address(adapter), bytes(""))
        );
        vm.prank(forwarder);
        adapter.onReport(
            _meta(),
            abi.encode(
                uint8(4),
                uint64(4),
                uint64(block.timestamp + 1 hours),
                TestnetConstants.CRE_CHAIN_SELECTOR,
                makeAddr("other"),
                bytes("")
            )
        );
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 0);
        assertEq(keeper.pokes(), 0);

        bytes memory soon = abi.encode(
            uint8(4),
            uint64(5),
            uint64(block.timestamp + 30 minutes),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(adapter),
            bytes("")
        );
        vm.warp(block.timestamp + 2 hours);
        vm.prank(forwarder);
        adapter.onReport(_meta(), soon);
        assertEq(adapter.lastNonce(), 0);
        assertEq(keeper.pokes(), 0);
    }

    function test_nonceGapAndReset() public {
        uint64 gap = adapter.maxNonceGap();
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, type(uint64).max, ""));
        assertEq(adapter.highestSeenNonce(), 0);
        assertEq(keeper.pokes(), 0);

        keeper.setResult(true, false);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, gap, ""));
        assertEq(adapter.lastNonce(), gap);

        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.NonceGap.selector);
        adapter.resetNonce(type(uint64).max);
        vm.prank(timelock);
        adapter.resetNonce(uint64(gap + 1));
        assertEq(adapter.lastNonce(), uint64(gap + 1));

        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, uint64(gap + 1), ""));
        assertEq(keeper.pokes(), 1, "reset nonce is stale");
    }

    function test_pauseDiscardsAndDoesNotPoke() public {
        vm.prank(guardian);
        adapter.pause();
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(keeper.pokes(), 0);
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 1);
        vm.prank(timelock);
        adapter.unpause();
        keeper.setResult(true, true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(keeper.pokes(), 1);
        assertEq(adapter.lastNonce(), 1);
    }

    function test_simForwarderRejectedAndProbeIsCheap() public {
        address[] memory fw = new address[](1);
        fw[0] = TestnetConstants.CRE_SIM_FORWARDER;
        vm.expectRevert(VeriYieldCreKeeperAdapter.SimForwarder.selector);
        new VeriYieldCreKeeperAdapter(_init(address(keeper), address(module)), fw);

        module.setTwoKey(true);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.SimForwarder.selector);
        adapter.setForwarder(TestnetConstants.CRE_SIM_FORWARDER, true);
        assertFalse(adapter.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));

        uint256 before = gasleft();
        bool listed = adapter.isForwarder(TestnetConstants.CRE_SIM_FORWARDER);
        uint256 used = before - gasleft();
        assertFalse(listed);
        assertLt(used, CreSimGuard.PROBE_GAS);

        SimProbeHarness harness = new SimProbeHarness();
        harness.check(address(adapter));
        harness.check(address(keeper));
        CreSimThrowaway sim = new CreSimThrowaway(TestnetConstants.CRE_SIM_FORWARDER);
        ExpensiveForwarderProbe costly = new ExpensiveForwarderProbe();
        vm.expectRevert(CreSimGuard.SimForwarder.selector);
        harness.check(address(sim));
        vm.expectRevert(CreSimGuard.SimForwarder.selector);
        harness.check(address(costly));
    }

    function test_constructorBlocksMainnetAndCodelessKeeper() public {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(VeriYieldCreKeeperAdapter.MainnetBlocked.selector);
        new VeriYieldCreKeeperAdapter(_init(address(keeper), address(module)), fw);

        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.expectRevert(VeriYieldCreKeeperAdapter.MainnetBlocked.selector);
            new VeriYieldCreKeeperAdapter(_init(address(keeper), address(module)), fw);
        }

        vm.chainId(31337);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(_init(address(0xBEEF), address(module)), fw);
    }

    function test_onReportRevertsOnEveryMainnetChainId() public {
        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.prank(forwarder);
            vm.expectRevert(VeriYieldCreKeeperAdapter.MainnetBlocked.selector);
            adapter.onReport(_meta(), _report(4, 1, ""));
        }
        vm.chainId(31337);
    }

    function test_constructorRejectsEachBadWorkflowInput() public {
        address[] memory fw = new address[](1);
        fw[0] = forwarder;

        VeriYieldCreKeeperAdapter.Init memory zeroId = _init(address(keeper), address(module));
        zeroId.workflowId = bytes32(0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(zeroId, fw);

        VeriYieldCreKeeperAdapter.Init memory zeroOwner = _init(address(keeper), address(module));
        zeroOwner.workflowOwner = address(0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(zeroOwner, fw);

        VeriYieldCreKeeperAdapter.Init memory emptyName = _init(address(keeper), address(module));
        emptyName.workflowName = "";
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(emptyName, fw);

        VeriYieldCreKeeperAdapter.Init memory blankName = _init(address(keeper), address(module));
        blankName.workflowName = "   ";
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(blankName, fw);

        VeriYieldCreKeeperAdapter.Init memory zeroSelector = _init(address(keeper), address(module));
        zeroSelector.chainSelector = 0;
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(zeroSelector, fw);

        VeriYieldCreKeeperAdapter.Init memory zeroKeeper = _init(address(keeper), address(module));
        zeroKeeper.keeper = address(0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(zeroKeeper, fw);

        VeriYieldCreKeeperAdapter.Init memory zeroModule = _init(address(keeper), address(module));
        zeroModule.guardianModule = address(0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(zeroModule, fw);

        VeriYieldCreKeeperAdapter.Init memory zeroTimelock = _init(address(keeper), address(module));
        zeroTimelock.timelock = address(0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(zeroTimelock, fw);

        VeriYieldCreKeeperAdapter.Init memory keeperPlaceholder = _init(address(keeper), address(module));
        keeperPlaceholder.workflowId = adapter.PLACEHOLDER_KEEPER_WORKFLOW_ID();
        vm.expectRevert(VeriYieldCreKeeperAdapter.PlaceholderWorkflow.selector);
        new VeriYieldCreKeeperAdapter(keeperPlaceholder, fw);

        VeriYieldCreKeeperAdapter.Init memory receiverPlaceholder = _init(address(keeper), address(module));
        receiverPlaceholder.workflowId = adapter.PLACEHOLDER_RECEIVER_WORKFLOW_ID();
        vm.expectRevert(VeriYieldCreKeeperAdapter.PlaceholderWorkflow.selector);
        new VeriYieldCreKeeperAdapter(receiverPlaceholder, fw);

        VeriYieldCreKeeperAdapter.Init memory ownerA = _init(address(keeper), address(module));
        ownerA.workflowOwner = adapter.PLACEHOLDER_WORKFLOW_OWNER();
        vm.expectRevert(VeriYieldCreKeeperAdapter.PlaceholderWorkflow.selector);
        new VeriYieldCreKeeperAdapter(ownerA, fw);

        VeriYieldCreKeeperAdapter.Init memory ownerB = _init(address(keeper), address(module));
        ownerB.workflowOwner = adapter.PLACEHOLDER_WORKFLOW_OWNER_B();
        vm.expectRevert(VeriYieldCreKeeperAdapter.PlaceholderWorkflow.selector);
        new VeriYieldCreKeeperAdapter(ownerB, fw);

        VeriYieldCreKeeperAdapter.Init memory simOwner = _init(address(keeper), address(module));
        simOwner.workflowOwner = TestnetConstants.CRE_SIM_FORWARDER;
        vm.expectRevert(VeriYieldCreKeeperAdapter.SimForwarder.selector);
        new VeriYieldCreKeeperAdapter(simOwner, fw);

        address[] memory zeroForwarder = new address[](1);
        zeroForwarder[0] = address(0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        new VeriYieldCreKeeperAdapter(_init(address(keeper), address(module)), zeroForwarder);

        address[] memory emptyForwarders = new address[](0);
        vm.expectRevert(VeriYieldCreKeeperAdapter.EmptyForwarders.selector);
        new VeriYieldCreKeeperAdapter(_init(address(keeper), address(module)), emptyForwarders);
    }

    function test_constructorHappyPathWithRealisticTuple() public {
        // Shape matches the 32-byte id `cre workflow deploy` prints. This is a
        // test fixture, not a registered workflow.
        bytes32 realisticId = 0xa1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890;
        address realisticOwner = makeAddr("cre-workflow-owner");
        VeriYieldCreKeeperAdapter.Init memory init = _init(address(keeper), address(module));
        init.workflowId = realisticId;
        init.workflowName = "veriyield-keeper";
        init.workflowOwner = realisticOwner;
        address[] memory fw = new address[](1);
        fw[0] = TestnetConstants.CRE_FORWARDER;
        VeriYieldCreKeeperAdapter wired = new VeriYieldCreKeeperAdapter(init, fw);
        bytes10 encoded = wired.encodeWorkflowName("veriyield-keeper");
        assertTrue(wired.allowedWorkflows(wired.workflowKey(realisticId, encoded, realisticOwner)));
        assertEq(wired.workflowExpiry(wired.workflowKey(realisticId, encoded, realisticOwner)), 0);
        assertTrue(wired.isForwarder(TestnetConstants.CRE_FORWARDER));
        assertFalse(wired.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));
        assertEq(wired.CHAIN_SELECTOR(), TestnetConstants.CRE_CHAIN_SELECTOR);
        assertEq(wired.lastNonce(), 0);
    }

    function test_onReportAcceptsTheAllowListedTuple() public {
        keeper.setResult(true, true);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 1);
        assertEq(adapter.highestSeenNonce(), 1);
        assertEq(keeper.pokes(), 1);
        assertFalse(adapter.paused());
    }

    function test_onReportRejectsWrongWorkflow() public {
        vm.prank(forwarder);
        adapter.onReport(_metaWith(keccak256("other-workflow"), name, owner), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 0);
        assertEq(keeper.pokes(), 0);
    }

    function test_onReportRejectsExpiredReport() public {
        bytes memory soon = abi.encode(
            uint8(4),
            uint64(1),
            uint64(block.timestamp + 30 minutes),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(adapter),
            bytes("")
        );
        vm.warp(block.timestamp + 2 hours);
        vm.prank(forwarder);
        adapter.onReport(_meta(), soon);
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 1);
        assertEq(keeper.pokes(), 0);
    }

    function test_onReportRejectsNonceGap() public {
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, type(uint64).max, ""));
        assertEq(adapter.highestSeenNonce(), 0);
        assertEq(adapter.lastNonce(), 0);
        assertEq(keeper.pokes(), 0);
    }

    function test_onReportRejectsWrongChainAndWrongReceiver() public {
        vm.prank(forwarder);
        adapter.onReport(
            _meta(),
            abi.encode(uint8(4), uint64(1), uint64(block.timestamp + 1 hours), uint64(1), address(adapter), bytes(""))
        );
        vm.prank(forwarder);
        adapter.onReport(
            _meta(),
            abi.encode(
                uint8(4),
                uint64(1),
                uint64(block.timestamp + 1 hours),
                TestnetConstants.CRE_CHAIN_SELECTOR,
                makeAddr("other-receiver"),
                bytes("")
            )
        );
        assertEq(adapter.highestSeenNonce(), 0);
        assertEq(adapter.lastNonce(), 0);
        assertEq(keeper.pokes(), 0);
    }

    function test_onReportRejectsWhenPaused() public {
        vm.prank(guardian);
        adapter.pause();
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(keeper.pokes(), 0);
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 1);
        assertTrue(adapter.paused());
    }

    function test_scriptRefusesMainnetBeforeAnyFork() public {
        DeployCreKeeperAdapter script = new DeployCreKeeperAdapter();
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(DeployCreKeeperAdapter.MainnetBlocked.selector);
        script.run();
    }

    function test_noCustody() public {
        vm.deal(address(this), 1);
        (bool paid,) = address(adapter).call{value: 1}("");
        assertFalse(paid);
        assertEq(address(adapter).balance, 0);
    }

    function test_moduleConfirmDoesNotArmAndSafeGuardianCallsDirectly() public {
        ConfirmingGuardian gate = new ConfirmingGuardian(guardian);
        gate.setTwoKey(true);
        VeriYieldCreKeeperAdapter gated = _newAdapter(address(keeper), address(gate), forwarder);
        address next = makeAddr("next-forwarder");
        bytes32 op = keccak256(abi.encode("forwarder", next, uint64(0)));
        gate.confirm(op);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
        gated.setForwarder(next, true);

        ContractGuardian safe = new ContractGuardian();
        ConfirmingGuardian safeGate = new ConfirmingGuardian(address(safe));
        safeGate.setTwoKey(true);
        VeriYieldCreKeeperAdapter safeAdapter = _newAdapter(address(keeper), address(safeGate), forwarder);
        safe.armForwarder(safeAdapter, next);
        vm.prank(timelock);
        safeAdapter.setForwarder(next, true);
        assertTrue(safeAdapter.isForwarder(next));
        vm.prank(timelock);
        safeAdapter.setForwarder(next, false);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
        safeAdapter.setForwarder(next, true);

        safe.pause(safeAdapter);
        assertTrue(safeAdapter.paused());
    }

    function test_eachLooseningConfirmationIsSpent() public {
        ConfirmingGuardian gate = new ConfirmingGuardian(guardian);
        gate.setTwoKey(true);
        VeriYieldCreKeeperAdapter gated = _newAdapter(address(keeper), address(gate), forwarder);
        bytes32 id = keccak256("expiry-tuple");
        uint64 far = uint64(block.timestamp + 10 days);
        vm.prank(guardian);
        gated.confirmWorkflowAdd(id, "veriyield-keeper", owner, far);
        vm.prank(timelock);
        gated.setWorkflow(id, "veriyield-keeper", owner, true, far);

        vm.prank(guardian);
        gated.confirmWorkflowExpiry(id, "veriyield-keeper", owner, 0);
        vm.prank(timelock);
        gated.setWorkflow(id, "veriyield-keeper", owner, true, 0);
        uint64 near = uint64(block.timestamp + 1 hours);
        vm.prank(timelock);
        gated.setWorkflow(id, "veriyield-keeper", owner, true, near);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
        gated.setWorkflow(id, "veriyield-keeper", owner, true, 0);
        vm.prank(guardian);
        gated.confirmWorkflowExpiry(id, "veriyield-keeper", owner, 0);
        vm.prank(timelock);
        gated.setWorkflow(id, "veriyield-keeper", owner, true, 0);

        vm.prank(guardian);
        gated.confirmMaxNonceGap(2_000);
        vm.prank(timelock);
        gated.setMaxNonceGap(2_000);
        vm.prank(timelock);
        gated.setMaxNonceGap(1_000);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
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
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
        gated.setMinGas(500_000);

        vm.prank(makeAddr("stranger"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGuardian.selector);
        gated.confirmForwarder(makeAddr("nope"));
    }

    function test_workflowExpiryDiscardsBeforeTheNonceMoves() public {
        module.setTwoKey(true);
        uint64 exp = uint64(block.timestamp + 1 hours);
        vm.prank(timelock);
        adapter.setWorkflow(WORKFLOW_ID, "veriyield-keeper", owner, true, exp);
        vm.warp(uint256(exp) + 1);
        vm.prank(forwarder);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 0);
        assertEq(adapter.highestSeenNonce(), 0);
        assertEq(keeper.pokes(), 0);
    }

    function test_gasFloorAndStarvedPokeDoNotStick() public {
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setMinGas(499_999);
        vm.prank(timelock);
        adapter.setMinGas(800_000);
        uint256 floor = adapter.DEFAULT_MIN_GAS();
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
        adapter.setMinGas(floor);

        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.InsufficientGas.selector);
        adapter.onReport{gas: 400_000}(_meta(), _report(4, 1, ""));
        assertEq(adapter.lastNonce(), 0);
        assertEq(keeper.pokes(), 0);

        GasHungryKeeper hog = new GasHungryKeeper();
        VeriYieldCreKeeperAdapter hungry = _newAdapter(address(hog), address(module), forwarder);
        bytes memory meta = abi.encodePacked(WORKFLOW_ID, name, owner, bytes2(uint16(1)));
        bytes memory report = abi.encode(
            uint8(4),
            uint64(1),
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(hungry),
            bytes("")
        );
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.InsufficientGas.selector);
        hungry.onReport{gas: 600_000}(meta, report);
        assertEq(hungry.lastNonce(), 0);
        vm.prank(forwarder);
        hungry.onReport(meta, report);
        assertEq(hungry.lastNonce(), 1);
    }

    function testFuzz_strangerNeverPokes(address caller) public {
        vm.assume(caller != forwarder);
        vm.prank(caller);
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotForwarder.selector);
        adapter.onReport(_meta(), _report(4, 1, ""));
        assertEq(keeper.pokes(), 0);
    }

    function _newAdapter(address keeper_, address module_, address forwarder_)
        internal
        returns (VeriYieldCreKeeperAdapter)
    {
        address[] memory fw = new address[](1);
        fw[0] = forwarder_;
        return new VeriYieldCreKeeperAdapter(_init(keeper_, module_), fw);
    }

    function _init(address keeper_, address module_) internal view returns (VeriYieldCreKeeperAdapter.Init memory) {
        return VeriYieldCreKeeperAdapter.Init({
            keeper: keeper_,
            guardianModule: module_,
            timelock: timelock,
            chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
            workflowId: WORKFLOW_ID,
            workflowName: "veriyield-keeper",
            workflowOwner: owner
        });
    }

    function _report(uint8 action, uint64 nonce, bytes memory payload) internal view returns (bytes memory) {
        return abi.encode(
            action,
            nonce,
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(adapter),
            payload
        );
    }

    function _meta() internal view returns (bytes memory) {
        return _metaWith(WORKFLOW_ID, name, owner);
    }

    function _metaWith(bytes32 id, bytes10 workflowName, address workflowOwner) internal pure returns (bytes memory) {
        return abi.encodePacked(id, workflowName, workflowOwner, bytes2(uint16(7)));
    }
}
