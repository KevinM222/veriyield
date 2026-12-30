// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {console2} from "forge-std/console2.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";
import {DeployCreKeeperAdapter} from "../script/DeployCreKeeperAdapter.s.sol";
import {CreForwarderFixture, IFwd} from "./CreForwarderE2E.t.sol";

/// @dev Burns about 422_676 gas inside poke, the live heavy-path measurement.
contract BurnKeeper {
    uint256 public constant TARGET = 422_676;
    uint256 public pokes;
    uint256 public burned;

    function poke() external returns (bool, bool) {
        pokes += 1;
        uint256 start = gasleft();
        uint256 floor = start - TARGET;
        uint256 x = 1;
        while (gasleft() > floor) {
            x = uint256(keccak256(abi.encode(x)));
        }
        burned = start - gasleft();
        return (x == 0, true);
    }

    function isForwarder(address) external pure returns (bool) {
        return false;
    }
}

/// @notice Real Base Sepolia forwarder into the keeper adapter. No broadcast.
contract CreKeeperAdapterForkTest is CreForwarderFixture {
    uint256 internal constant WORKFLOW_GAS_LIMIT = 950_000;

    bytes32 internal constant REALISTIC_WORKFLOW_ID =
        0xa1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890;
    string internal constant REALISTIC_WORKFLOW_NAME = "veriyield-keeper";

    function test_dryRunScriptPlaceholderTupleIsRejected() public {
        DeployCreKeeperAdapter script = new DeployCreKeeperAdapter();
        vm.expectRevert(VeriYieldCreKeeperAdapter.PlaceholderWorkflow.selector);
        script.run();
    }

    function test_liveKeeperAdapterBindsWithARealisticTuple() public {
        DeployCreKeeperAdapter script = new DeployCreKeeperAdapter();
        VeriYieldCreKeeperAdapter wired = _deployLiveAdapter(script);
        assertEq(wired.KEEPER(), script.KEEPER());
        assertTrue(wired.isForwarder(TestnetConstants.CRE_FORWARDER));
        assertFalse(wired.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));
        assertEq(wired.CHAIN_SELECTOR(), TestnetConstants.CRE_CHAIN_SELECTOR);
        AllocatorGuard guard = TestnetKeeper(payable(script.KEEPER())).guard();
        assertTrue(guard.allocators(script.KEEPER()));
        assertFalse(guard.allocators(address(wired)));
        (bool answered,) = script.KEEPER()
            .staticcall(abi.encodeWithSignature("isForwarder(address)", TestnetConstants.CRE_SIM_FORWARDER));
        assertFalse(answered, "deployed v1 keeper has no isForwarder");
    }

    function test_livePokeThroughTheForwarderFitsTheWorkflowGasLimit() public {
        DeployCreKeeperAdapter script = new DeployCreKeeperAdapter();
        TestnetKeeper live = TestnetKeeper(payable(script.KEEPER()));
        _ensureLivePokeCanWork(live);
        _measureDirectPokes(live);
        VeriYieldCreKeeperAdapter wired = _deployLiveAdapter(script);
        _deliverLiveAndReplay(live, wired);
    }

    function _deployLiveAdapter(DeployCreKeeperAdapter script) internal returns (VeriYieldCreKeeperAdapter) {
        address owner_ = makeAddr("cre-workflow-owner");
        address[] memory fw = new address[](1);
        fw[0] = TestnetConstants.CRE_FORWARDER;
        return new VeriYieldCreKeeperAdapter(
            VeriYieldCreKeeperAdapter.Init({
                keeper: script.KEEPER(),
                guardianModule: script.GUARDIAN_MODULE(),
                timelock: script.TIMELOCK_72(),
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: REALISTIC_WORKFLOW_ID,
                workflowName: REALISTIC_WORKFLOW_NAME,
                workflowOwner: owner_
            }),
            fw
        );
    }

    /// @dev The live tip can sit inside the 12h report pace, the 1h cooldown,
    /// and a spent 24h move window. Warp and roll past all three so the poke
    /// does real work, then keep the gas-limit check.
    function _ensureLivePokeCanWork(TestnetKeeper live) internal {
        TestnetKeeper.Preview memory head = live.preview();
        if (head.canReport || head.canAllocate) return;
        uint256 jump = BaseConstants.EPOCH + 1;
        vm.warp(block.timestamp + jump);
        vm.roll(block.number + (jump / 2) + 1);
        head = live.preview();
        console2.log("warped canReport", head.canReport);
        console2.log("warped canAllocate", head.canAllocate);
        assertTrue(head.canReport || head.canAllocate, "poke still idle after warp");
    }

    function _measureDirectPokes(TestnetKeeper live) internal {
        console2.log("fork block", block.number);
        TestnetKeeper.Preview memory head = live.preview();
        console2.log("head canReport", head.canReport);
        console2.log("head canAllocate", head.canAllocate);
        console2.logBytes32(head.reportSkip);
        console2.logBytes32(head.allocateSkip);

        uint256 snap = vm.snapshotState();
        uint256 directStart = gasleft();
        (bool headReported, bool headAllocated) = live.poke();
        console2.log("head poke gas", directStart - gasleft());
        console2.log("head poke reported", headReported);
        console2.log("head poke allocated", headAllocated);
        // Head state moves with the live keeper's 12h report pace. Match preview
        // instead of requiring TOO_SOON, which is no longer true at the tip.
        // A report can change idle, the epoch budget, or the cooldown, so
        // preview.canAllocate is not required to survive poke() after canReport.
        assertEq(headReported, head.canReport);
        if (head.canReport && head.canAllocate && !headAllocated) {
            console2.log("allocate skipped after report");
            TestnetKeeper.Preview memory afterReport = live.preview();
            assertFalse(afterReport.canAllocate, "allocate failed while preview still allowed it");
        } else if (head.canReport && headAllocated) {
            // A report can free epoch room or idle, so poke may allocate even
            // when the preview taken before the report said it could not.
            console2.log("allocate followed the report");
        } else {
            assertEq(headAllocated, head.canAllocate);
        }
        assertTrue(headReported || headAllocated);
        assertTrue(vm.revertToState(snap));

        uint256 heavySnap = vm.snapshotState();
        vm.warp(block.timestamp + 12 hours);
        uint256 heavyStart = gasleft();
        (bool heavyReported, bool heavyAllocated) = live.poke();
        uint256 heavyGas = heavyStart - gasleft();
        console2.log("heavy poke gas", heavyGas);
        console2.log("heavy poke reported", heavyReported);
        console2.log("heavy poke allocated", heavyAllocated);
        // 500_000 is VeriYieldCreKeeperAdapter.DEFAULT_MIN_GAS. After EIP-150 the
        // callee receives 63/64, so the floor has to cover this poke.
        assertLt(heavyGas * 64 / 63, 500_000);
        assertTrue(vm.revertToState(heavySnap));
    }

    function _deliverLiveAndReplay(TestnetKeeper live, VeriYieldCreKeeperAdapter wired) internal {
        address owner_ = makeAddr("cre-workflow-owner");
        vm.warp(block.timestamp + 12 hours);
        uint256 debtBefore = live.preview().currentDebt;
        uint256 reportGas = _deliver(
            wired, REALISTIC_WORKFLOW_ID, REALISTIC_WORKFLOW_NAME, owner_, 1, keccak256("keeper-heavy")
        );
        console2.log("heavy onReport via forwarder gas", reportGas);
        assertLt(reportGas, WORKFLOW_GAS_LIMIT, "heavy path above 950k");
        assertEq(wired.lastNonce(), 1);
        uint256 debtAfter = live.preview().currentDebt;
        assertGe(debtAfter, debtBefore);

        uint256 idleGas = _deliver(
            wired, REALISTIC_WORKFLOW_ID, REALISTIC_WORKFLOW_NAME, owner_, 2, keccak256("keeper-idle")
        );
        console2.log("idle onReport via forwarder gas", idleGas);
        assertLt(idleGas, WORKFLOW_GAS_LIMIT);
        assertEq(wired.lastNonce(), 2);
        uint256 debtAfterIdle = live.preview().currentDebt;

        _deliver(
            wired, REALISTIC_WORKFLOW_ID, REALISTIC_WORKFLOW_NAME, owner_, 1, keccak256("keeper-replay")
        );
        assertEq(wired.lastNonce(), 2);
        assertEq(live.preview().currentDebt, debtAfterIdle, "replay must not poke");
    }

    function test_burnedPokeThroughTheForwarderFitsTheWorkflowGasLimit() public {
        BurnKeeper burner = new BurnKeeper();
        address timelock = makeAddr("tl-burn");
        vm.etch(timelock, hex"fe");
        address[] memory fw = new address[](1);
        fw[0] = PROD;
        VeriYieldCreKeeperAdapter wired = new VeriYieldCreKeeperAdapter(
            VeriYieldCreKeeperAdapter.Init({
                keeper: address(burner),
                guardianModule: address(module),
                timelock: timelock,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: REALISTIC_WORKFLOW_ID,
                workflowName: REALISTIC_WORKFLOW_NAME,
                workflowOwner: makeAddr("cre-workflow-owner")
            }),
            fw
        );

        bytes memory body = abi.encode(
            uint8(4),
            uint64(1),
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(wired),
            bytes("")
        );
        bytes memory meta =
            abi.encodePacked(REALISTIC_WORKFLOW_ID, _name(REALISTIC_WORKFLOW_NAME), makeAddr("cre-workflow-owner"), bytes2(uint16(1)));
        uint256 snap = vm.snapshotState();
        vm.prank(PROD);
        uint256 onReportStart = gasleft();
        wired.onReport(meta, body);
        uint256 onReportGas = onReportStart - gasleft();
        console2.log("burn onReport gas", onReportGas);
        console2.log("burn inside poke", burner.burned());
        assertLt(onReportGas, WORKFLOW_GAS_LIMIT);
        assertEq(burner.pokes(), 1);
        assertTrue(vm.revertToState(snap));

        uint256 forwarderGas =
            _deliver(wired, REALISTIC_WORKFLOW_ID, REALISTIC_WORKFLOW_NAME, makeAddr("cre-workflow-owner"), 1, keccak256("burn-forwarder"));
        console2.log("burn forwarder report gas", forwarderGas);
        console2.log("burn inside poke via forwarder", burner.burned());
        assertLt(forwarderGas, WORKFLOW_GAS_LIMIT, "422k poke path above 950k");
        assertLt(burner.burned() * 64 / 63, 500_000, "minGas 500k no longer covers the poke");
        assertEq(wired.lastNonce(), 1);
        assertEq(burner.pokes(), 1);
        assertGt(burner.burned(), 400_000);

        _deliver(wired, REALISTIC_WORKFLOW_ID, REALISTIC_WORKFLOW_NAME, makeAddr("cre-workflow-owner"), 1, keccak256("burn-replay"));
        assertEq(burner.pokes(), 1, "replay must not poke");
    }

    function _deliver(
        VeriYieldCreKeeperAdapter wired,
        bytes32 workflowId,
        string memory workflowName,
        address workflowOwner,
        uint64 nonce,
        bytes32 execId
    ) internal returns (uint256 used) {
        bytes memory body = abi.encode(
            uint8(4),
            nonce,
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(wired),
            bytes("")
        );
        bytes memory raw = _raw(execId, workflowId, _name(workflowName), workflowOwner, bytes2(uint16(nonce)), body);
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        uint256 start = gasleft();
        IFwd(PROD).report(address(wired), raw, ctx, _sigs(raw, ctx));
        used = start - gasleft();
        assertTrue(IFwd(PROD).getTransmissionInfo(address(wired), execId, bytes2(uint16(nonce))).success);
    }
}
