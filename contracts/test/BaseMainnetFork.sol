// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Base mainnet fork selection that does not fail the suite when the
/// RPC cannot serve a block. `BASE_MAINNET_RPC_URL` is preferred when it is
/// set (an archive endpoint). The URL is never logged.
abstract contract BaseMainnetFork is Test {
    /// @dev A recent Base block the swap tests were written against. Public
    /// `mainnet.base.org` often cannot serve it. An archive URL can.
    uint256 internal constant BASE_MAINNET_PIN = 70_472_711;

    /// @dev Fork Base at `pin` when this RPC has that block, otherwise at the
    /// block the RPC is willing to serve. Returns false when neither works.
    function _selectBaseMainnet(uint256 pin) internal returns (bool) {
        string memory rpc = _baseMainnetRpc();
        if (pin != 0 && _forkAt(rpc, pin)) return true;
        return _forkHead(rpc);
    }

    function _baseMainnetRpc() internal view returns (string memory rpc) {
        if (vm.envExists("BASE_MAINNET_RPC_URL")) {
            rpc = vm.envString("BASE_MAINNET_RPC_URL");
            if (bytes(rpc).length != 0) return rpc;
        }
        return vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org"));
    }

    function _forkAt(string memory rpc, uint256 pin) internal returns (bool) {
        try vm.createSelectFork(rpc, pin) returns (uint256) {
            return block.chainid == BaseConstants.CHAIN_ID && block.number == pin;
        } catch {
            return false;
        }
    }

    function _forkHead(string memory rpc) internal returns (bool) {
        try vm.createSelectFork(rpc) returns (uint256) {
            return block.chainid == BaseConstants.CHAIN_ID && block.number != 0;
        } catch {
            return false;
        }
    }

    /// @dev Base Sepolia at the head this RPC will serve. `BASE_SEPOLIA_RPC_URL`
    /// overrides the public endpoint. The URL is never logged. False means skip.
    function _selectBaseSepolia() internal returns (bool) {
        string memory rpc = _baseSepoliaRpc();
        try vm.createSelectFork(rpc) returns (uint256) {
            return block.chainid == TestnetConstants.CHAIN_ID && block.number != 0;
        } catch {
            return false;
        }
    }

    function _baseSepoliaRpc() internal view returns (string memory rpc) {
        if (vm.envExists("BASE_SEPOLIA_RPC_URL")) {
            rpc = vm.envString("BASE_SEPOLIA_RPC_URL");
            if (bytes(rpc).length != 0) return rpc;
        }
        return "https://sepolia.base.org";
    }
}
