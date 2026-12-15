// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {console2} from "forge-std/console2.sol";

import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";
import {MockCreBook, MockCreGuard, CreGuardianStub} from "./CreReceiver.t.sol";

interface IFwd {
    function owner() external view returns (address);

    function setConfig(uint32 donId, uint32 configVersion, uint8 f, address[] calldata signers) external;

    function report(address receiver, bytes calldata rawReport, bytes calldata reportContext, bytes[] calldata signatures)
        external;

    function getTransmissionInfo(address receiver, bytes32 workflowExecutionId, bytes2 reportId)
        external
        view
        returns (TI memory);

    struct TI {
        bytes32 transmissionId;
        uint8 state;
        address transmitter;
        bool invalidReceiver;
        bool success;
        uint80 gasLimit;
    }
}

/// @dev Records exactly what the forwarder hands to onReport.
contract Recorder {
    uint256 public metaLen;
    bytes public meta;
    bytes public rep;
    uint256 public gasSeen;

    function supportsInterface(bytes4 i) external pure returns (bool) {
        return i == 0x805f2132 || i == 0x01ffc9a7;
    }

    function onReport(bytes calldata m, bytes calldata r) external {
        metaLen = m.length;
        meta = m;
        rep = r;
        gasSeen = gasleft();
    }
}

/// @notice Shared Base Sepolia fork for the production forwarder.
/// The funded receiver allow-lists only production. The URL is never logged.
/// A fork that cannot be created is skipped.
abstract contract CreForwarderFixture is BaseMainnetFork {
    address internal constant PROD = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
    address internal constant SIM = 0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5;
    bytes32 internal constant WF_ID = 0x500458b7d0296adb61feb026e083bcaf242063d3621c1b9d7966cc978f7f3c01;
    address internal constant WF_OWNER = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    uint32 internal constant DON = 987654;
    uint32 internal constant CFGV = 1;

    MockCreBook internal book;
    MockCreGuard internal guard;
    CreGuardianStub internal module;
    VeriYieldCreReceiver internal receiver;
    Recorder internal rec;
    uint256[] internal keys;
    address[] internal signers;

    function setUp() public {
        if (!_selectBaseSepolia()) {
            vm.skip(true);
            return;
        }
        vm.warp(block.timestamp);
        book = new MockCreBook();
        guard = new MockCreGuard();
        module = new CreGuardianStub(makeAddr("guardian"));
        rec = new Recorder();
        address[] memory fw = new address[](1);
        fw[0] = PROD;
        address tl = makeAddr("tl");
        vm.etch(tl, hex"fe");
        receiver = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(guard),
                guardianModule: address(module),
                timelock: tl,
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WF_ID,
                workflowName: "veriyield",
                workflowOwner: WF_OWNER
            }),
            fw
        );
        assertFalse(receiver.isForwarder(SIM));
        for (uint256 i = 1; i <= 4; ++i) {
            keys.push(0xA11CE000 + i);
            signers.push(vm.addr(0xA11CE000 + i));
        }
        // Local fork only: impersonate the forwarder owner to install a throwaway signer set.
        vm.prank(IFwd(PROD).owner());
        IFwd(PROD).setConfig(DON, CFGV, 1, signers);
    }

    function _name(string memory n) internal pure returns (bytes10 out) {
        bytes32 h = sha256(bytes(n));
        bytes memory hx = new bytes(10);
        bytes16 hexits = "0123456789abcdef";
        for (uint256 i; i < 10; ++i) {
            uint8 b = uint8(h[i / 2]);
            hx[i] = hexits[i % 2 == 0 ? b >> 4 : b & 0x0f];
        }
        assembly {
            out := mload(add(hx, 32))
        }
    }

    /// @dev The 109-byte header the DON signs, then the encoded report body.
    function _raw(bytes32 execId, bytes32 wfId, bytes10 wfName, address owner, bytes2 reportId, bytes memory body)
        internal
        view
        returns (bytes memory)
    {
        return bytes.concat(
            bytes1(0x01),
            execId,
            bytes4(uint32(block.timestamp)),
            bytes4(DON),
            bytes4(CFGV),
            wfId,
            wfName,
            bytes20(owner),
            reportId,
            body
        );
    }

    function _sigs(bytes memory raw, bytes memory ctx) internal view returns (bytes[] memory s) {
        bytes32 h = keccak256(abi.encodePacked(keccak256(raw), ctx));
        s = new bytes[](2);
        for (uint256 i; i < 2; ++i) {
            (uint8 v, bytes32 r, bytes32 ss) = vm.sign(keys[i], h);
            s[i] = abi.encodePacked(r, ss, uint8(v - 27));
        }
    }

    function _body(address who, uint8 action, uint64 nonce, bytes memory payload) internal view returns (bytes memory) {
        return abi.encode(
            action, nonce, uint64(block.timestamp + 1 hours), TestnetConstants.CRE_CHAIN_SELECTOR, who, payload
        );
    }

    function _trade(bytes32 id) internal view returns (bytes memory) {
        return abi.encode(id, address(1), address(2), uint256(5), uint256(0), uint24(500), block.timestamp + 1 hours);
    }

}

/// @notice Reports delivered by the real Base Sepolia forwarders.
contract CreForwarderE2E is CreForwarderFixture {
    function test_name_encoding_matches_cli_algorithm() public view {
        assertEq(_name("veriyield"), bytes10(hex"30316434663137356333"));
        assertEq(receiver.encodeWorkflowName("veriyield"), bytes10(hex"30316434663137356333"));
        assertEq(_name("my_workflow"), bytes10(hex"62373666336165316465"));
    }

    function test_prod_forwarder_metadata_is_64_bytes_with_reportId() public {
        bytes memory body = _body(address(rec), 1, 1, _trade(bytes32("a")));
        bytes memory raw = _raw(keccak256("exec1"), WF_ID, _name("veriyield"), WF_OWNER, 0xBEEF, body);
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        IFwd(PROD).report(address(rec), raw, ctx, _sigs(raw, ctx));
        console2.log("prod metadata length", rec.metaLen());
        assertEq(rec.metaLen(), 64);
        assertEq(bytes(rec.rep()).length, raw.length - 109);
        assertEq(keccak256(rec.rep()), keccak256(body), "report == encodedPayload exactly");
        bytes memory m = rec.meta();
        assertEq(bytes32(this.slice(m, 0, 32)), WF_ID);
        assertEq(bytes2(this.slice(m, 62, 2)), bytes2(0xBEEF));
    }

    function slice(bytes calldata b, uint256 o, uint256 l) external pure returns (bytes memory) {
        return b[o:o + l];
    }

    function test_sim_forwarder_metadata_length() public {
        bytes memory body = _body(address(rec), 1, 1, _trade(bytes32("a")));
        bytes memory raw = _raw(keccak256("exec2"), WF_ID, _name("veriyield"), WF_OWNER, 0x0000, body);
        vm.prank(makeAddr("anybody"));
        IFwd(SIM).report(address(rec), raw, "", new bytes[](0));
        console2.log("sim metadata length", rec.metaLen());
        assertEq(rec.metaLen(), 64);
    }

    function test_e2e_prod_forwarder_into_receiver() public {
        bytes memory body = _body(address(receiver), 1, 1, _trade(bytes32("a")));
        bytes memory raw = _raw(keccak256("exec3"), WF_ID, _name("veriyield"), WF_OWNER, 0x0001, body);
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        uint256 g0 = gasleft();
        IFwd(PROD).report(address(receiver), raw, ctx, _sigs(raw, ctx));
        console2.log("gas for report() via prod forwarder + mock strategy", g0 - gasleft());
        assertEq(receiver.lastNonce(), 1);
        assertEq(book.trades(), 1);
        IFwd.TI memory ti = IFwd(PROD).getTransmissionInfo(address(receiver), keccak256("exec3"), 0x0001);
        assertTrue(ti.success);
        vm.expectRevert();
        IFwd(PROD).report(address(receiver), raw, ctx, _sigs(raw, ctx));
    }

    function test_e2e_unknown_workflow_is_marked_success() public {
        bytes memory body = _body(address(receiver), 1, 1, _trade(bytes32("a")));
        bytes memory raw =
            _raw(keccak256("exec4"), keccak256("other"), _name("veriyield"), WF_OWNER, 0x0001, body);
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        IFwd(PROD).report(address(receiver), raw, ctx, _sigs(raw, ctx));
        assertEq(receiver.lastNonce(), 0);
        assertTrue(IFwd(PROD).getTransmissionInfo(address(receiver), keccak256("exec4"), 0x0001).success);
    }

    function test_e2e_strategy_fail_marks_forwarder_success_nonce_unused() public {
        book.setFail(true);
        bytes memory body = _body(address(receiver), 1, 1, _trade(bytes32("a")));
        bytes memory raw = _raw(keccak256("exec5"), WF_ID, _name("veriyield"), WF_OWNER, 0x0001, body);
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        IFwd(PROD).report(address(receiver), raw, ctx, _sigs(raw, ctx));
        assertEq(receiver.lastNonce(), 0);
        assertTrue(
            IFwd(PROD).getTransmissionInfo(address(receiver), keccak256("exec5"), 0x0001).success,
            "forwarder: SUCCEEDED, cannot be retried"
        );
    }

    /// @dev The simulation forwarder still accepts anyone. The funded receiver does not.
    function test_forged_sim_forwarder_is_rejected() public {
        address attacker = makeAddr("attacker");
        bytes memory body = _body(address(receiver), 1, 7, _trade(bytes32("evil")));
        bytes memory raw = _raw(keccak256("whatever"), WF_ID, _name("veriyield"), WF_OWNER, 0x0000, body);
        vm.prank(attacker);
        try IFwd(SIM).report(address(receiver), raw, "", new bytes[](0)) {} catch {}
        assertEq(receiver.lastNonce(), 0, "forged trade rejected");
        assertEq(book.trades(), 0);

        bytes memory brick = abi.encode(
            uint8(3),
            type(uint64).max,
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(receiver),
            abi.encode(address(book), uint256(0), uint256(10))
        );
        bytes memory raw2 = _raw(keccak256("w2"), WF_ID, _name("veriyield"), WF_OWNER, 0x0000, brick);
        vm.prank(attacker);
        try IFwd(SIM).report(address(receiver), raw2, "", new bytes[](0)) {} catch {}
        assertEq(receiver.lastNonce(), 0, "nonce not bricked");

        bytes memory raw3 =
            _raw(keccak256("genuine"), WF_ID, _name("veriyield"), WF_OWNER, 0x0001, _body(address(receiver), 1, 8, _trade(bytes32("ok"))));
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        IFwd(PROD).report(address(receiver), raw3, ctx, _sigs(raw3, ctx));
        assertEq(book.trades(), 1, "genuine report still runs");
        assertEq(receiver.lastNonce(), 8);
    }
}
