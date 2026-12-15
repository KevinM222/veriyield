// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {CreSimThrowaway} from "../src/CreSimThrowaway.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Deploys a throwaway CRE consumer that allow-lists only the
/// simulation forwarder. It is not {VeriYieldCreReceiver}. This script never
/// grants trader or allocator and never sends tokens. `cre workflow simulate
/// --broadcast` must target this contract. Nothing is broadcast. No key is read.
contract DeployCreSimReceiver is Script {
    address public receiver;

    error BroadcastRefused();
    error WrongChain(uint256 chainId);

    function run() external {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        deploy();
        console2.log("sim receiver", receiver);
    }

    function deploy() public returns (address) {
        if (_broadcasting()) revert BroadcastRefused();
        receiver = address(new CreSimThrowaway(TestnetConstants.CRE_SIM_FORWARDER));
        return receiver;
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
