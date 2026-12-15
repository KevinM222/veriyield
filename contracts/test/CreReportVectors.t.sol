// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @dev Records every decoded field so the test can compare them with the vector.
contract CreVectorStrategy {
    bytes32 public intentId;
    address public tokenIn;
    address public tokenOut;
    uint256 public amountIn;
    uint256 public minOut;
    uint24 public poolFee;
    uint256 public deadline;
    uint256 public trades;
    uint256 public flats;

    function executeTrade(
        bytes32 id,
        address tin,
        address tout,
        uint256 amt,
        uint256 minAmountOut,
        uint24 fee,
        uint256 dl
    ) external returns (uint256) {
        (intentId, tokenIn, tokenOut, amountIn, minOut, poolFee, deadline) = (id, tin, tout, amt, minAmountOut, fee, dl);
        trades++;
        return amt;
    }

    function flattenToUSDC(bytes32 id, address tin, uint256 minUsdcOut, uint24 fee, uint256 dl)
        external
        returns (uint256)
    {
        (intentId, tokenIn, tokenOut, amountIn, minOut, poolFee, deadline) =
        (id, tin, address(0), 0, minUsdcOut, fee, dl);
        flats++;
        return minUsdcOut;
    }
}

contract CreVectorGuard {
    address public strategy;
    uint256 public target;
    uint256 public loss;
    uint256 public calls;

    function setTargetDebt(address strategy_, uint256 target_, uint256 loss_) external {
        (strategy, target, loss) = (strategy_, target_, loss_);
        calls++;
    }
}

contract CreVectorGuardian {
    address public guardian = address(0xBEEF);
    bool public twoKeyShutdown;

    function requiresLooseningConfirm() external pure returns (bool) {
        return false;
    }
}

/// @notice Cross-check for the TypeScript CRE report encoder (cre/peg-rate-verification/creReport.ts). The reports in
/// test/fixtures/cre-report-vectors.json were written by creReportVectors.ts. Here they are decoded with the
/// receiver's own abi.decode types and delivered to a real VeriYieldCreReceiver through onReport. No fork, no broadcast.
contract CreReportVectorsTest is Test {
    bytes32 internal constant WORKFLOW_ID = keccak256("veriyield.cre.vectors");
    address internal forwarder = makeAddr("vector-forwarder");
    address internal owner = makeAddr("vector-workflow-owner");

    string internal json;
    VeriYieldCreReceiver internal receiver;
    CreVectorStrategy internal strategy;
    CreVectorGuard internal guard;

    struct ReceiverInit {
        address strategy;
        address guard;
        address guardianModule;
        address timelock;
        uint64 chainSelector;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
    }

    struct ReceiverInitWired {
        address strategy;
        address guard;
        address guardianModule;
        address timelock;
        uint64 chainSelector;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
        bool wired;
    }

    function _withWired(ReceiverInit memory i) internal pure returns (ReceiverInitWired memory) {
        return ReceiverInitWired(
            i.strategy,
            i.guard,
            i.guardianModule,
            i.timelock,
            i.chainSelector,
            i.workflowId,
            i.workflowName,
            i.workflowOwner,
            true
        );
    }

    /// @dev PR #136 requires code at every wired address, including the timelock.
    function _withCode(address a) internal returns (address) {
        vm.etch(a, hex"00");
        return a;
    }

    /// @dev forge-std deployCodeTo without the hard failure: run the creation code at `where` (so the
    /// constructor's storage lands there), then install the runtime code. False if the constructor reverts.
    function _deployAt(bytes memory args, address where) internal returns (bool) {
        bytes memory creation = abi.encodePacked(vm.getCode("VeriYieldCreReceiver.sol:VeriYieldCreReceiver"), args);
        vm.etch(where, creation);
        (bool ok, bytes memory runtime) = where.call("");
        if (!ok || runtime.length == 0) {
            vm.etch(where, "");
            return false;
        }
        vm.etch(where, runtime);
        return true;
    }

    string[6] internal names = ["trade", "flatten", "setTargetDebt", "wrongChain", "tradeMax", "debtZero"];

    function setUp() public {
        vm.warp(1_700_000_000);
        json = vm.readFile(string.concat(vm.projectRoot(), "/test/fixtures/cre-report-vectors.json"));
        strategy = new CreVectorStrategy();
        guard = new CreVectorGuard();
        CreVectorGuardian module = new CreVectorGuardian();
        address[] memory forwarders = new address[](1);
        forwarders[0] = forwarder;
        address at = vm.parseJsonAddress(json, ".receiver");
        // The constructor arguments are encoded from local structs so this test compiles and runs with the
        // receiver on main (Init ends with a `wired` flag) and after PR #136 (no `wired`): the main layout is
        // tried first, then the one without the flag.
        ReceiverInit memory init = ReceiverInit({
            strategy: address(strategy),
            guard: address(guard),
            guardianModule: address(module),
            timelock: _withCode(makeAddr("vector-timelock")),
            chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
            workflowId: WORKFLOW_ID,
            workflowName: "my_workflow",
            workflowOwner: owner
        });
        bool deployed =
            _deployAt(abi.encode(_withWired(init), forwarders), at) || _deployAt(abi.encode(init, forwarders), at);
        assertTrue(deployed, "VeriYieldCreReceiver constructor rejected both Init layouts");
        receiver = VeriYieldCreReceiver(payable(at));
    }

    function test_constantsMatchTheEncoder() public view {
        assertEq(uint256(receiver.CHAIN_SELECTOR()), vm.parseJsonUint(json, ".chainSelector"));
        assertEq(uint256(TestnetConstants.CRE_CHAIN_SELECTOR), 10344971235874465080);
        assertEq(receiver.ACTION_EXECUTE_TRADE(), 1);
        assertEq(receiver.ACTION_FLATTEN(), 2);
        assertEq(receiver.ACTION_SET_TARGET_DEBT(), 3);
        assertEq(vm.parseJsonUint(json, ".trade.payloadBytes"), 224);
        assertEq(vm.parseJsonUint(json, ".flatten.payloadBytes"), 160);
        assertEq(vm.parseJsonUint(json, ".setTargetDebt.payloadBytes"), 96);
    }

    /// Every vector decodes with exactly the receiver's types, to exactly the fields the encoder was given.
    function test_vectorsDecodeWithTheReceiverTypes() public view {
        for (uint256 i = 0; i < names.length; ++i) {
            string memory k = string.concat(".", names[i]);
            bytes memory report = vm.parseJsonBytes(json, string.concat(k, ".report"));
            assertEq(report.length, vm.parseJsonUint(json, string.concat(k, ".reportBytes")), names[i]);
            (uint8 action, uint64 nonce, uint64 expiry, uint64 selector, address to, bytes memory payload) =
                abi.decode(report, (uint8, uint64, uint64, uint64, address, bytes));
            assertEq(uint256(action), vm.parseJsonUint(json, string.concat(k, ".action")), names[i]);
            assertEq(uint256(nonce), vm.parseJsonUint(json, string.concat(k, ".nonce")), names[i]);
            assertEq(uint256(expiry), vm.parseJsonUint(json, string.concat(k, ".expiry")), names[i]);
            assertEq(uint256(selector), vm.parseJsonUint(json, string.concat(k, ".chainSelector")), names[i]);
            assertEq(to, vm.parseJsonAddress(json, string.concat(k, ".receiver")), names[i]);
            assertEq(payload, vm.parseJsonBytes(json, string.concat(k, ".payload")), names[i]);
            assertEq(payload.length, vm.parseJsonUint(json, string.concat(k, ".payloadBytes")), names[i]);
            string memory f = string.concat(k, ".fields.");
            if (action == 1) {
                assertEq(payload.length, 224);
                (bytes32 id, address tin, address tout, uint256 amt, uint256 minOut, uint24 fee, uint256 dl) =
                    abi.decode(payload, (bytes32, address, address, uint256, uint256, uint24, uint256));
                assertEq(id, vm.parseJsonBytes32(json, string.concat(f, "intentId")));
                assertEq(tin, vm.parseJsonAddress(json, string.concat(f, "tokenIn")));
                assertEq(tout, vm.parseJsonAddress(json, string.concat(f, "tokenOut")));
                assertEq(amt, vm.parseJsonUint(json, string.concat(f, "amountIn")));
                assertEq(minOut, vm.parseJsonUint(json, string.concat(f, "minAmountOut")));
                assertEq(uint256(fee), vm.parseJsonUint(json, string.concat(f, "poolFee")));
                assertEq(dl, vm.parseJsonUint(json, string.concat(f, "deadline")));
            } else if (action == 2) {
                assertEq(payload.length, 160);
                (bytes32 id, address tin, uint256 minOut, uint24 fee, uint256 dl) =
                    abi.decode(payload, (bytes32, address, uint256, uint24, uint256));
                assertEq(id, vm.parseJsonBytes32(json, string.concat(f, "intentId")));
                assertEq(tin, vm.parseJsonAddress(json, string.concat(f, "tokenIn")));
                assertEq(minOut, vm.parseJsonUint(json, string.concat(f, "minUsdcOut")));
                assertEq(uint256(fee), vm.parseJsonUint(json, string.concat(f, "poolFee")));
                assertEq(dl, vm.parseJsonUint(json, string.concat(f, "deadline")));
            } else {
                assertEq(action, 3);
                assertEq(payload.length, 96);
                (address s, uint256 target, uint256 loss) = abi.decode(payload, (address, uint256, uint256));
                assertEq(s, vm.parseJsonAddress(json, string.concat(f, "strategy")));
                assertEq(target, vm.parseJsonUint(json, string.concat(f, "targetDebt")));
                assertEq(loss, vm.parseJsonUint(json, string.concat(f, "maxLossBps")));
            }
        }
    }

    /// The three "accept" vectors run through the real onReport in nonce order; the wrong-chain one is discarded.
    function test_goldenReportsExecuteThroughOnReport() public {
        bytes memory meta = _meta(); // computed first: _meta() makes an external call that would consume vm.prank
        vm.prank(forwarder);
        receiver.onReport(meta, vm.parseJsonBytes(json, ".trade.report"));
        assertEq(receiver.lastNonce(), 1);
        assertEq(strategy.trades(), 1);
        assertEq(strategy.intentId(), vm.parseJsonBytes32(json, ".trade.fields.intentId"));
        assertEq(strategy.tokenIn(), TestnetConstants.USDC);
        assertEq(strategy.tokenOut(), TestnetConstants.WETH);
        assertEq(strategy.amountIn(), 100_000_000);
        assertEq(strategy.minOut(), 0);
        assertEq(uint256(strategy.poolFee()), 500);
        assertEq(strategy.deadline(), 1_900_000_000);

        vm.prank(forwarder);
        receiver.onReport(meta, vm.parseJsonBytes(json, ".flatten.report"));
        assertEq(receiver.lastNonce(), 2);
        assertEq(strategy.flats(), 1);
        assertEq(strategy.intentId(), vm.parseJsonBytes32(json, ".flatten.fields.intentId"));
        assertEq(strategy.tokenIn(), TestnetConstants.WETH);
        assertEq(strategy.minOut(), 99_000_000);

        vm.prank(forwarder);
        receiver.onReport(meta, vm.parseJsonBytes(json, ".setTargetDebt.report"));
        assertEq(receiver.lastNonce(), 3);
        assertEq(guard.calls(), 1);
        assertEq(guard.strategy(), vm.parseJsonAddress(json, ".setTargetDebt.fields.strategy"));
        assertEq(guard.target(), 30_000_000);
        assertEq(guard.loss(), 1);

        vm.expectEmit(true, true, false, true, address(receiver));
        emit VeriYieldCreReceiver.ReportRejected(WORKFLOW_ID, 4, 3, VeriYieldCreReceiver.WrongChain.selector);
        vm.prank(forwarder);
        receiver.onReport(meta, vm.parseJsonBytes(json, ".wrongChain.report"));
        assertEq(receiver.lastNonce(), 3);
        assertEq(guard.calls(), 1);
    }

    /// A vector with one byte cut from the payload is refused by the receiver's exact length check.
    function test_truncatedPayloadReverts() public {
        bytes memory payload = vm.parseJsonBytes(json, ".setTargetDebt.payload");
        bytes memory short = new bytes(payload.length - 32);
        for (uint256 i = 0; i < short.length; ++i) {
            short[i] = payload[i];
        }
        bytes memory report = abi.encode(
            uint8(3), uint64(1), uint64(1_900_000_000), TestnetConstants.CRE_CHAIN_SELECTOR, address(receiver), short
        );
        bytes memory meta = _meta();
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreReceiver.BadPayload.selector);
        receiver.onReport(meta, report);
    }

    function _meta() internal view returns (bytes memory) {
        return abi.encodePacked(WORKFLOW_ID, receiver.encodeWorkflowName("my_workflow"), owner, bytes2(uint16(7)));
    }
}
