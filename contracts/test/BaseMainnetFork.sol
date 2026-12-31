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

    /// @dev Fork Base at `pin` when any RPC has that block, otherwise at the
    /// block an RPC is willing to serve. Tries the archive URL, `BASE_RPC_URL`,
    /// then public fallbacks. Pin attempts run before head attempts so a public
    /// RPC that cannot serve history does not skip a later archive URL. Each URL
    /// is retried once. Returns false when none work.
    function _selectBaseMainnet(uint256 pin) internal returns (bool) {
        string[5] memory rpcs = _baseMainnetRpcs();
        if (pin != 0) {
            for (uint256 attempt; attempt < 2; ++attempt) {
                for (uint256 i; i < rpcs.length; ++i) {
                    if (bytes(rpcs[i]).length == 0) continue;
                    if (_forkAt(rpcs[i], pin)) return true;
                }
            }
        }
        for (uint256 attempt; attempt < 2; ++attempt) {
            for (uint256 i; i < rpcs.length; ++i) {
                if (bytes(rpcs[i]).length == 0) continue;
                if (_forkHead(rpcs[i])) return true;
            }
        }
        return false;
    }

    function _baseMainnetRpc() internal view returns (string memory rpc) {
        string[5] memory rpcs = _baseMainnetRpcs();
        for (uint256 i; i < rpcs.length; ++i) {
            if (bytes(rpcs[i]).length != 0) return rpcs[i];
        }
        return "https://base.publicnode.com";
    }

    function _baseMainnetRpcs() internal view returns (string[5] memory rpcs) {
        if (vm.envExists("BASE_MAINNET_RPC_URL")) rpcs[0] = vm.envString("BASE_MAINNET_RPC_URL");
        if (vm.envExists("BASE_RPC_URL")) rpcs[1] = vm.envString("BASE_RPC_URL");
        rpcs[2] = "https://base.publicnode.com";
        rpcs[3] = "https://mainnet.base.org";
        rpcs[4] = "https://base.drpc.org";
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

    /// @dev Select `chainId` from `primary`, then `fallbackRpc`. Each URL is retried with backoff.
    function _selectChain(string memory primary, string memory fallbackRpc, uint256 chainId) internal returns (bool) {
        string[4] memory rpcs;
        rpcs[0] = primary;
        rpcs[1] = fallbackRpc;
        return _selectRpcs(rpcs, chainId, 0);
    }

    /// @dev Pin `pin` when an RPC can serve it, otherwise the head that RPC will serve.
    /// Retries each URL with backoff so a 429 does not fail the suite on the first miss.
    function _selectRpcs(string[4] memory rpcs, uint256 chainId, uint256 pin) internal returns (bool) {
        if (pin != 0) {
            for (uint256 attempt; attempt < 3; ++attempt) {
                if (attempt != 0) vm.sleep(400 * attempt);
                for (uint256 i; i < rpcs.length; ++i) {
                    if (bytes(rpcs[i]).length == 0) continue;
                    if (_forkChainAt(rpcs[i], chainId, pin)) return true;
                }
            }
        }
        for (uint256 attempt; attempt < 3; ++attempt) {
            if (attempt != 0) vm.sleep(400 * attempt);
            for (uint256 i; i < rpcs.length; ++i) {
                if (bytes(rpcs[i]).length == 0) continue;
                if (_forkChainHead(rpcs[i], chainId)) return true;
            }
        }
        return false;
    }

    function _forkChainAt(string memory rpc, uint256 chainId, uint256 pin) internal returns (bool) {
        try vm.createSelectFork(rpc, pin) returns (uint256) {
            return block.chainid == chainId && block.number == pin;
        } catch {
            return false;
        }
    }

    function _forkChainHead(string memory rpc, uint256 chainId) internal returns (bool) {
        try vm.createSelectFork(rpc) returns (uint256) {
            return block.chainid == chainId && block.number != 0;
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
