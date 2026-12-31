// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Mainnet fork selection. A pinned fork fails closed when no RPC can
/// serve that block. `BASE_MAINNET_RPC_URL` is preferred when it is set.
/// The URL is never logged.
abstract contract BaseMainnetFork is Test {
    /// @dev Base block the swap tests were written against.
    uint256 internal constant BASE_MAINNET_PIN = 70_472_711;

    /// @dev Fork Base at `pin`. Tries the archive URL, `BASE_RPC_URL`, then
    /// public RPCs that can serve history. Fails closed if none can serve the pin.
    function _selectBaseMainnet(uint256 pin) internal returns (bool) {
        if (pin == 0) return false;
        string[6] memory rpcs = _baseMainnetRpcs();
        for (uint256 i; i < rpcs.length; ++i) {
            if (bytes(rpcs[i]).length == 0) continue;
            if (_forkChainAt(rpcs[i], BaseConstants.CHAIN_ID, pin)) return true;
        }
        return false;
    }

    function _baseMainnetRpcs() internal view returns (string[6] memory rpcs) {
        if (vm.envExists("BASE_MAINNET_RPC_URL")) rpcs[0] = vm.envString("BASE_MAINNET_RPC_URL");
        if (vm.envExists("BASE_RPC_URL")) rpcs[1] = vm.envString("BASE_RPC_URL");
        // publicnode cannot serve the older Yearn and System pin, so archive RPCs come first.
        rpcs[2] = "https://mainnet.base.org";
        rpcs[3] = "https://base.drpc.org";
        rpcs[4] = "https://base.gateway.tenderly.co";
        rpcs[5] = "https://base.publicnode.com";
    }

    /// @dev Recent blocks the historical-state RPCs served on 2026-12-31.
    /// Mainnet fork tests pin these so a later read cannot hit `block not found`.
    uint256 internal constant ETHEREUM_MAINNET_PIN = 26_747_562;
    uint256 internal constant BASE_RECENT_PIN = 77_493_133;
    uint256 internal constant ARBITRUM_MAINNET_PIN = 538_246_567;
    uint256 internal constant OPTIMISM_MAINNET_PIN = 161_543_963;
    uint256 internal constant POLYGON_MAINNET_PIN = 99_988_868;
    uint256 internal constant AVALANCHE_MAINNET_PIN = 104_502_472;

    /// @dev Fork `chainId` at its recent pin. Tries RPCs that serve historical
    /// state. Fails closed if none can serve the pin. No head fallback.
    function _selectPinnedMainnet(uint256 chainId) internal returns (bool) {
        uint256 pin = _mainnetPin(chainId);
        if (pin == 0) return false;
        string[6] memory rpcs = _pinnedMainnetRpcs(chainId);
        for (uint256 i; i < rpcs.length; ++i) {
            if (bytes(rpcs[i]).length == 0) continue;
            if (_forkChainAt(rpcs[i], chainId, pin)) return true;
        }
        return false;
    }

    function _mainnetPin(uint256 chainId) internal pure returns (uint256) {
        if (chainId == 1) return ETHEREUM_MAINNET_PIN;
        if (chainId == 8453) return BASE_RECENT_PIN;
        if (chainId == 42161) return ARBITRUM_MAINNET_PIN;
        if (chainId == 10) return OPTIMISM_MAINNET_PIN;
        if (chainId == 137) return POLYGON_MAINNET_PIN;
        if (chainId == 43114) return AVALANCHE_MAINNET_PIN;
        return 0;
    }

    function _pinnedMainnetRpcs(uint256 chainId) internal view returns (string[6] memory rpcs) {
        if (chainId == 1) {
            if (vm.envExists("ETH_RPC_URL")) rpcs[0] = vm.envString("ETH_RPC_URL");
            rpcs[1] = "https://eth.drpc.org";
            rpcs[2] = "https://cloudflare-eth.com";
        } else if (chainId == 8453) {
            if (vm.envExists("BASE_MAINNET_RPC_URL")) rpcs[0] = vm.envString("BASE_MAINNET_RPC_URL");
            else if (vm.envExists("BASE_RPC_URL")) rpcs[0] = vm.envString("BASE_RPC_URL");
            rpcs[1] = "https://mainnet.base.org";
            rpcs[2] = "https://base.drpc.org";
            rpcs[3] = "https://base.gateway.tenderly.co";
            rpcs[4] = "https://base.publicnode.com";
        } else if (chainId == 42161) {
            if (vm.envExists("ARBITRUM_RPC_URL")) rpcs[0] = vm.envString("ARBITRUM_RPC_URL");
            // The official RPC keeps only a short state window, so the pin uses archive endpoints first.
            rpcs[1] = "https://arb-pokt.nodies.app";
            rpcs[2] = "https://arbitrum.meowrpc.com";
            rpcs[3] = "https://arb1.arbitrum.io/rpc";
        } else if (chainId == 10) {
            if (vm.envExists("OPTIMISM_RPC_URL")) rpcs[0] = vm.envString("OPTIMISM_RPC_URL");
            // publicnode rejects archive reads, so pinned forks use endpoints that serve the pin.
            rpcs[1] = "https://optimism.gateway.tenderly.co";
            rpcs[2] = "https://op-pokt.nodies.app";
            rpcs[3] = "https://optimism.drpc.org";
            rpcs[4] = "https://mainnet.optimism.io";
        } else if (chainId == 137) {
            if (vm.envExists("POLYGON_RPC_URL")) rpcs[0] = vm.envString("POLYGON_RPC_URL");
            rpcs[1] = "https://polygon.gateway.tenderly.co";
            rpcs[2] = "https://polygon.drpc.org";
        } else if (chainId == 43114) {
            if (vm.envExists("AVALANCHE_RPC_URL")) rpcs[0] = vm.envString("AVALANCHE_RPC_URL");
            // publicnode timed out on the pinned archive read, so the official endpoint is tried first.
            rpcs[1] = "https://api.avax.network/ext/bc/C/rpc";
            rpcs[2] = "https://avalanche-c-chain-rpc.publicnode.com";
            rpcs[3] = "https://avalanche.drpc.org";
        }
    }

    function _forkChainAt(string memory rpc, uint256 chainId, uint256 pin) internal returns (bool) {
        try vm.createSelectFork(rpc, pin) returns (uint256) {
            // Arbitrum's block.number is the L1 block, so it will not equal the L2 pin.
            if (chainId != 42161 && block.number != pin) return false;
            if (block.chainid != chainId) return false;
            // A fork can select and still fail the next archive read. Reject that RPC.
            try this.archiveCodeSize(_archiveProbe(chainId)) returns (uint256 size) {
                return size != 0;
            } catch {
                return false;
            }
        } catch {
            return false;
        }
    }

    function archiveCodeSize(address target) external view returns (uint256) {
        return target.code.length;
    }

    function _archiveProbe(uint256 chainId) internal pure returns (address) {
        if (chainId == 1) return 0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2;
        if (chainId == 8453) return 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5;
        return 0x794a61358D6845594F94dc1DB02A252b5b4814aD;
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
