// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Deploys a CRE receiver that allow-lists only the simulation forwarder.
/// It is not granted trader or allocator, and this script never funds it.
/// `cre workflow simulate --broadcast` must target this contract, not the
/// receiver wired to the strategy. Nothing is broadcast. No key is read.
contract DeployCreSimReceiver is Script {
    /// @dev Distinct from the funded receiver's placeholder so a copied report
    /// does not match both allow-lists.
    bytes32 public constant SIM_WORKFLOW_ID = keccak256("veriyield.cre.sim.placeholder");
    string public constant SIM_WORKFLOW_NAME = "veriyield-sim";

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

    /// @dev No `setTrader`, no `setAllocator`, no token transfer. The strategy,
    /// guard, module, and timelock addresses are placeholders with no roles.
    function deploy() public returns (address) {
        if (_broadcasting()) revert BroadcastRefused();
        address[] memory forwarders = new address[](1);
        forwarders[0] = TestnetConstants.CRE_SIM_FORWARDER;
        receiver = address(
            new VeriYieldCreReceiver(
                VeriYieldCreReceiver.Init({
                    strategy: address(0x1),
                    guard: address(0x2),
                    guardianModule: address(0x3),
                    timelock: address(0x4),
                    chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                    workflowId: SIM_WORKFLOW_ID,
                    workflowName: SIM_WORKFLOW_NAME,
                    workflowOwner: address(0x5),
                    wired: false
                }),
                forwarders
            )
        );
        return receiver;
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
