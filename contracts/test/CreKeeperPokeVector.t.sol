// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Solidity abi.encode cross-check for the action-4 keeper poke report.
/// The bytes in test/fixtures/cre-keeper-poke-vector.json were produced by
/// `cast abi-encode`. The TypeScript encoder is checked against the same file
/// in cre/peg-rate-verification/creKeeperReport.test.ts. No fork, no broadcast,
/// no deployment.
contract CreKeeperPokeVectorTest is Test {
    address internal constant KEEPER = 0x50fbcf3d2BF63C923b8f710A82AA919714B06513;

    string internal json;

    function setUp() public {
        json = vm.readFile(string.concat(vm.projectRoot(), "/test/fixtures/cre-keeper-poke-vector.json"));
    }

    function test_castVectorMatchesAbiEncode() public view {
        address receiver = vm.parseJsonAddress(json, ".receiver");
        address keeper = vm.parseJsonAddress(json, ".keeper");
        assertTrue(receiver != keeper);
        assertEq(keeper, KEEPER);
        assertEq(vm.parseJsonUint(json, ".action"), 4);
        assertEq(vm.parseJsonUint(json, ".payloadBytes"), 0);
        assertEq(vm.parseJsonUint(json, ".reportBytes"), 224);
        assertEq(vm.parseJsonUint(json, ".gasLimit"), 950_000);
        assertEq(uint256(TestnetConstants.CRE_CHAIN_SELECTOR), vm.parseJsonUint(json, ".chainSelector"));

        bytes memory payload = vm.parseJsonBytes(json, ".payload");
        assertEq(payload.length, 0);
        bytes memory encoded = abi.encode(
            uint8(vm.parseJsonUint(json, ".action")),
            uint64(vm.parseJsonUint(json, ".nonce")),
            uint64(vm.parseJsonUint(json, ".expiry")),
            uint64(vm.parseJsonUint(json, ".chainSelector")),
            receiver,
            payload
        );
        bytes memory report = vm.parseJsonBytes(json, ".report");
        assertEq(encoded, report);
        assertEq(report.length, 224);

        (uint8 action, uint64 nonce, uint64 expiry, uint64 selector, address to, bytes memory body) =
            abi.decode(report, (uint8, uint64, uint64, uint64, address, bytes));
        assertEq(action, 4);
        assertEq(nonce, 7);
        assertEq(expiry, 1_900_000_000);
        assertEq(selector, TestnetConstants.CRE_CHAIN_SELECTOR);
        assertEq(to, receiver);
        assertEq(body.length, 0);
    }
}
