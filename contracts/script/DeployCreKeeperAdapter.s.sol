// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";

/// @notice Dry-run deploy of {VeriYieldCreKeeperAdapter} bound to the live v1
/// keeper. There is no v2 keeper, so this is the keeper the adapter pokes.
/// The keeper address is a constructor immutable. A later v2 keeper is a new
/// deployment of the same contract, not a setter.
///
/// `forge script` with no `--broadcast` forks Base Sepolia and deploys in the
/// simulation. `--broadcast` reverts. No key is read. The manifest is not
/// read or written. Nothing is registered with CRE. That waits for Kevin.
contract DeployCreKeeperAdapter is Script {
    /// @dev Live v1 TestnetKeeper. Already an allocator on the v1 guard.
    address public constant KEEPER = 0x50fbcf3d2BF63C923b8f710A82AA919714B06513;
    address public constant GUARDIAN_MODULE = 0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C;
    address public constant TIMELOCK_72 = 0xebfa105406cf8856A2a7147Cf4e1F13350261c8e;

    /// @dev Placeholder tuple used when the env vars are unset. The adapter
    /// constructor rejects it. A no-broadcast dry-run may set
    /// `CRE_KEEPER_WORKFLOW_ID`, `CRE_KEEPER_WORKFLOW_NAME`, and
    /// `CRE_KEEPER_WORKFLOW_OWNER` to a test-only tuple that passes those
    /// checks. A real deploy still waits for the workflow `cre workflow deploy`
    /// prints, after Kevin's go-ahead. This script does not deploy a workflow.
    bytes32 public constant WORKFLOW_ID = keccak256("veriyield.cre.keeper.placeholder");
    string public constant WORKFLOW_NAME = "veriyield-keeper";
    address public constant WORKFLOW_OWNER = 0x278153327E62d01aa0702a1941b58942ABf08f2F;

    address public adapter;

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error NotWired();

    function run() external returns (address) {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        deploy();
        console2.log("adapter", adapter);
        console2.log("keeper", KEEPER);
        console2.log("forwarder", TestnetConstants.CRE_FORWARDER);
        console2.log("registration waits for Kevin");
        return adapter;
    }

    function deploy() public returns (address) {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        address[] memory forwarders = new address[](1);
        forwarders[0] = TestnetConstants.CRE_FORWARDER;
        (bytes32 workflowId, string memory workflowName, address workflowOwner) = _workflowTuple();
        adapter = address(
            new VeriYieldCreKeeperAdapter(
                VeriYieldCreKeeperAdapter.Init({
                    keeper: KEEPER,
                    guardianModule: GUARDIAN_MODULE,
                    timelock: TIMELOCK_72,
                    chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                    workflowId: workflowId,
                    workflowName: workflowName,
                    workflowOwner: workflowOwner
                }),
                forwarders
            )
        );
        _assertWired(VeriYieldCreKeeperAdapter(payable(adapter)));
        return adapter;
    }

    function _assertWired(VeriYieldCreKeeperAdapter wired) internal view {
        if (wired.KEEPER() != KEEPER) revert NotWired();
        if (address(TestnetKeeper(payable(KEEPER)).vault()) == address(0)) revert NotWired();
        if (!wired.isForwarder(TestnetConstants.CRE_FORWARDER)) revert NotWired();
        if (wired.isForwarder(TestnetConstants.CRE_SIM_FORWARDER)) revert NotWired();
        if (wired.CHAIN_SELECTOR() != TestnetConstants.CRE_CHAIN_SELECTOR) revert NotWired();
        if (wired.minGas() != wired.DEFAULT_MIN_GAS()) revert NotWired();
        if (GuardianModule(GUARDIAN_MODULE).guardian() == address(0)) revert NotWired();
        AllocatorGuard guard = TestnetKeeper(payable(KEEPER)).guard();
        if (!guard.allocators(KEEPER)) revert NotWired();
        if (guard.allocators(address(wired))) revert NotWired();
    }

    /// @dev Env overrides the committed placeholder. Unset vars keep the
    /// placeholder, which the adapter constructor rejects.
    function _workflowTuple() internal view returns (bytes32 workflowId, string memory workflowName, address workflowOwner) {
        workflowId = vm.envOr("CRE_KEEPER_WORKFLOW_ID", WORKFLOW_ID);
        workflowName = vm.envOr("CRE_KEEPER_WORKFLOW_NAME", WORKFLOW_NAME);
        workflowOwner = vm.envOr("CRE_KEEPER_WORKFLOW_OWNER", WORKFLOW_OWNER);
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
