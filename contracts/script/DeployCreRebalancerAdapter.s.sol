// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {VeriYieldCreRebalancerAdapter} from "../src/VeriYieldCreRebalancerAdapter.sol";

/// @notice Dry-run deploy of {VeriYieldCreRebalancerAdapter} bound to the
/// current Base Sepolia v2 guard. `--broadcast` reverts. No key is read.
/// The adapter is not granted allocator. That grant waits for Kevin.
contract DeployCreRebalancerAdapter is Script {
    using stdJson for string;

    string public constant MANIFEST = "./deployments/base-sepolia.v2.json";

    bytes32 public constant WORKFLOW_ID = keccak256("veriyield.cre.rebalancer.placeholder");
    string public constant WORKFLOW_NAME = "veriyield-rebalancer";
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
        console2.log("forwarder", TestnetConstants.CRE_FORWARDER);
        console2.log("allocator grant waits for Kevin");
        console2.log("registration waits for Kevin");
        return adapter;
    }

    function deploy() public returns (address) {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        string memory json = vm.readFile(MANIFEST);
        address vault = json.readAddress(".vault");
        address strategy = json.readAddress(".strategy");
        address guard = json.readAddress(".allocatorGuard");
        address module = json.readAddress(".guardianModule");
        address timelock = json.readAddress(".timelock72");
        address sequencerFeed = json.readAddress(".sequencerBypass");
        address[] memory forwarders = new address[](1);
        forwarders[0] = TestnetConstants.CRE_FORWARDER;
        (bytes32 workflowId, string memory workflowName, address workflowOwner) = _workflowTuple();
        adapter = address(
            new VeriYieldCreRebalancerAdapter(
                VeriYieldCreRebalancerAdapter.Init({
                    vault: vault,
                    strategy: strategy,
                    guard: guard,
                    guardianModule: module,
                    timelock: timelock,
                    priceFeed: TestnetConstants.USDC_USD_FEED,
                    sequencerFeed: sequencerFeed,
                    sequencerMode: 1,
                    sequencerGracePeriod: 0,
                    chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                    workflowId: workflowId,
                    workflowName: workflowName,
                    workflowOwner: workflowOwner
                }),
                forwarders
            )
        );
        _assertWired(VeriYieldCreRebalancerAdapter(payable(adapter)), vault, strategy, guard, module, sequencerFeed);
        return adapter;
    }

    function _assertWired(
        VeriYieldCreRebalancerAdapter wired,
        address vault,
        address strategy,
        address guard,
        address module,
        address sequencerFeed
    ) internal view {
        if (wired.VAULT() != vault) revert NotWired();
        if (wired.STRATEGY() != strategy) revert NotWired();
        if (wired.GUARD() != guard) revert NotWired();
        if (!wired.isForwarder(TestnetConstants.CRE_FORWARDER)) revert NotWired();
        if (wired.isForwarder(TestnetConstants.CRE_SIM_FORWARDER)) revert NotWired();
        if (wired.CHAIN_SELECTOR() != TestnetConstants.CRE_CHAIN_SELECTOR) revert NotWired();
        if (wired.PRICE_FEED() != TestnetConstants.USDC_USD_FEED) revert NotWired();
        if (wired.SEQUENCER_FEED() != sequencerFeed) revert NotWired();
        if (wired.SEQUENCER_GRACE_PERIOD() != BaseConstants.SEQUENCER_GRACE) revert NotWired();
        if (GuardianModule(module).guardian() == address(0)) revert NotWired();
        if (AllocatorGuard(guard).allocators(address(wired))) revert NotWired();
    }

    function _workflowTuple()
        internal
        view
        returns (bytes32 workflowId, string memory workflowName, address workflowOwner)
    {
        workflowId = vm.envOr("CRE_REBALANCER_WORKFLOW_ID", WORKFLOW_ID);
        workflowName = vm.envOr("CRE_REBALANCER_WORKFLOW_NAME", WORKFLOW_NAME);
        workflowOwner = vm.envOr("CRE_REBALANCER_WORKFLOW_OWNER", WORKFLOW_OWNER);
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
