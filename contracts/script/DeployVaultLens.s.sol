// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {PpsCheckpoint} from "../src/lens/PpsCheckpoint.sol";
import {VaultLens} from "../src/lens/VaultLens.sol";

/// @notice Dry-run deploy of {PpsCheckpoint} and {VaultLens}.
///
/// `forge script` with no `--broadcast` is the path CI runs. It forks Base
/// Sepolia when it is not already on chain 84532, deploys in the simulation,
/// and does not send a transaction. It does not write `deployments/base-sepolia.json`
/// and it does not read a private key.
///
/// A broadcast exists so the same file can be used later. It reverts on every
/// chain other than 84532 and 31337, including 8453 with `VERIYIELD_ALLOW_MAINNET`
/// set. `--broadcast` alone does not send: `VERIYIELD_DEPLOY_LENS` must be true.
/// The only key read is `VERIYIELD_TESTNET_PRIVATE_KEY`, and only on that path.
/// It is never logged. `PRIVATE_KEY` is not read.
contract DeployVaultLens is Script {
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BroadcastRefused();
    error TestnetKeyRequired();
    error ManifestChanged();
    error DeployFailed();

    string internal constant MANIFEST = "./deployments/base-sepolia.json";

    function run() external returns (address checkpoint, address lens) {
        bool broadcasting = _broadcasting();
        uint256 chainId = vm.getChainId();
        if (chainId == 8453) revert MainnetBlocked();
        bytes32 manifestBefore = keccak256(bytes(vm.readFile(MANIFEST)));

        if (broadcasting) {
            if (chainId != 84532 && chainId != 31337) revert WrongChain(chainId);
            if (!broadcastAllowed()) revert BroadcastRefused();
            uint256 key = _broadcastKey();
            vm.startBroadcast(key);
            (checkpoint, lens) = _deploy();
            vm.stopBroadcast();
            console2.log("deployer", vm.addr(key));
            console2.log("broadcast", uint256(1));
        } else {
            if (chainId != 84532 && chainId != 31337) revert WrongChain(chainId);
            if (chainId != 84532) {
                vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
            }
            chainId = vm.getChainId();
            if (chainId == 8453) revert MainnetBlocked();
            if (chainId != 84532 && chainId != 31337) revert WrongChain(chainId);
            (checkpoint, lens) = _deployDry();
            console2.log("broadcast", uint256(0));
        }

        _check(checkpoint, lens);
        if (keccak256(bytes(vm.readFile(MANIFEST))) != manifestBefore) revert ManifestChanged();
        console2.log("ppsCheckpoint", checkpoint);
        console2.log("vaultLens", lens);
        console2.log("chain", block.chainid);
        console2.log("manifest unchanged");
    }

    /// @notice Deploy on the current chain. No fork and no key. Tests use this.
    /// Reverts in a broadcast context and on any chain other than 84532 or 31337.
    function simulate() external returns (address checkpoint, address lens) {
        if (_broadcasting()) revert BroadcastRefused();
        uint256 chainId = vm.getChainId();
        if (chainId == 8453) revert MainnetBlocked();
        if (chainId != 84532 && chainId != 31337) revert WrongChain(chainId);
        bytes32 manifestBefore = keccak256(bytes(vm.readFile(MANIFEST)));
        (checkpoint, lens) = _deployDry();
        _check(checkpoint, lens);
        if (keccak256(bytes(vm.readFile(MANIFEST))) != manifestBefore) revert ManifestChanged();
    }

    /// @notice Explicit go-ahead. `--broadcast` alone does not send.
    function broadcastAllowed() public view returns (bool) {
        return vm.envOr("VERIYIELD_DEPLOY_LENS", false);
    }

    /// @notice Reverts unless `VERIYIELD_TESTNET_PRIVATE_KEY` is set and non-zero.
    /// Does not return or log the key. `PRIVATE_KEY` is ignored.
    function requireBroadcastKey() external view {
        _broadcastKey();
    }

    function _deployDry() internal returns (address checkpoint, address lens) {
        address payer = makeAddr("lens-deployer");
        vm.startPrank(payer);
        (checkpoint, lens) = _deploy();
        vm.stopPrank();
        console2.log("deployer", payer);
    }

    function _deploy() internal returns (address checkpoint, address lens) {
        checkpoint = address(new PpsCheckpoint());
        lens = address(new VaultLens(checkpoint));
    }

    function _check(address checkpoint, address lens) internal view {
        if (checkpoint.code.length == 0 || lens.code.length == 0) revert DeployFailed();
        if (address(VaultLens(lens).checkpoints()) != checkpoint) revert DeployFailed();
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }

    /// @dev Only `VERIYIELD_TESTNET_PRIVATE_KEY`. A generic `PRIVATE_KEY` is not a fallback.
    function _broadcastKey() internal view returns (uint256 key) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) revert TestnetKeyRequired();
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            if (named == 0) revert TestnetKeyRequired();
            return named;
        } catch {
            revert TestnetKeyRequired();
        }
    }
}
