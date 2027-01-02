// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";
import {VeriYieldCreRebalancerAdapter} from "../src/VeriYieldCreRebalancerAdapter.sol";
import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {CreChain} from "../src/libraries/CreChain.sol";
import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {CreGuardianStub} from "./CreReceiver.t.sol";

contract MultiMock {
    fallback() external {}
}

contract MultiSeq {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 0, block.timestamp - 2 hours, block.timestamp, 1);
    }
}

contract MultiFeed {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 100_000_000, block.timestamp, block.timestamp, 1);
    }
}

contract CreMultichainAdapterTest is Test {
    MultiMock internal keeper;
    MultiMock internal vault;
    MultiMock internal strategy;
    MultiMock internal guard;
    CreGuardianStub internal module;
    MultiFeed internal feed;
    MultiSeq internal sequencer;
    address internal timelock = makeAddr("timelock");
    address internal owner = makeAddr("owner");

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.etch(timelock, hex"fe");
        keeper = new MultiMock();
        vault = new MultiMock();
        strategy = new MultiMock();
        guard = new MultiMock();
        module = new CreGuardianStub(makeAddr("guardian"));
        feed = new MultiFeed();
        sequencer = new MultiSeq();
    }

    function test_keeperDeploysOnEachTestnetWithThatChainSelector() public {
        uint256[6] memory ids = [uint256(84532), 421614, 11155420, 11155111, 43113, 80002];
        for (uint256 i; i < ids.length; ++i) {
            vm.chainId(ids[i]);
            ChainConfig.Config memory cfg = ChainConfig.forChain(ids[i]);
            address[] memory fw = new address[](1);
            fw[0] = cfg.creForwarder;
            vm.etch(cfg.creForwarder, hex"fe");
            VeriYieldCreKeeperAdapter adapter = new VeriYieldCreKeeperAdapter(_keeperInit(cfg.ccipChainSelector), fw);
            assertEq(adapter.CHAIN_SELECTOR(), cfg.ccipChainSelector);
            assertTrue(adapter.isForwarder(cfg.creForwarder));
            assertFalse(adapter.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));
        }
        vm.chainId(31337);
    }

    function test_keeperRejectsSimulationForwarderAndWrongSelector() public {
        vm.chainId(421614);
        ChainConfig.Config memory cfg = ChainConfig.arbitrumSepolia();
        address[] memory fw = new address[](1);
        fw[0] = TestnetConstants.CRE_SIM_FORWARDER;
        vm.expectRevert(VeriYieldCreKeeperAdapter.SimForwarder.selector);
        new VeriYieldCreKeeperAdapter(_keeperInit(cfg.ccipChainSelector), fw);

        address other = makeAddr("codeful-not-forwarder");
        vm.etch(other, hex"fe");
        fw[0] = other;
        vm.expectRevert(CreChain.WrongForwarder.selector);
        new VeriYieldCreKeeperAdapter(_keeperInit(cfg.ccipChainSelector), fw);

        fw[0] = cfg.creForwarder;
        vm.etch(cfg.creForwarder, hex"fe");
        vm.expectRevert(CreChain.WrongChainSelector.selector);
        new VeriYieldCreKeeperAdapter(_keeperInit(TestnetConstants.CRE_CHAIN_SELECTOR), fw);
        vm.chainId(31337);
    }

    function test_rebalancerNoneModeOnEthereumSepoliaKeepsStalenessPath() public {
        vm.chainId(11155111);
        ChainConfig.Config memory cfg = ChainConfig.ethereumSepolia();
        vm.etch(cfg.creForwarder, hex"fe");
        VeriYieldCreRebalancerAdapter adapter = _rebalancer(cfg, 0, address(0));
        assertEq(adapter.SEQUENCER_MODE(), ChainConfig.SEQUENCER_NONE);
        assertEq(adapter.SEQUENCER_FEED(), address(0));
        assertEq(adapter.CHAIN_SELECTOR(), cfg.ccipChainSelector);
        vm.chainId(31337);
    }

    function test_rebalancerRejectsNoneOnRealSequencerChainAndBypasslessReal() public {
        vm.chainId(421614);
        ChainConfig.Config memory cfg = ChainConfig.arbitrumSepolia();
        vm.etch(cfg.creForwarder, hex"fe");
        vm.expectRevert(CreChain.BadSequencerMode.selector);
        _rebalancer(cfg, 0, address(0));

        VeriYieldCreRebalancerAdapter adapter = _rebalancer(cfg, 1, address(sequencer));
        assertEq(adapter.SEQUENCER_MODE(), ChainConfig.SEQUENCER_REAL);
        vm.chainId(31337);
    }

    function test_mainnetGuardBlocksEveryMainnetBroadcastWithoutTheFlag() public {
        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        GuardProbe probe = new GuardProbe();
        for (uint256 i; i < mains.length; ++i) {
            MainnetGuard.assertBroadcastAllowed(mains[i], false, false);
            vm.expectRevert(MainnetGuard.MainnetBlocked.selector);
            probe.check(mains[i], true, false);
            MainnetGuard.assertBroadcastAllowed(mains[i], true, true);
        }
    }

    function test_adaptersStayBlockedOnEveryMainnet() public {
        uint256[6] memory mains = [uint256(1), 8453, 42161, 10, 137, 43114];
        address[] memory fw = new address[](1);
        fw[0] = makeAddr("forwarder");
        for (uint256 i; i < mains.length; ++i) {
            vm.chainId(mains[i]);
            vm.expectRevert(VeriYieldCreKeeperAdapter.MainnetBlocked.selector);
            new VeriYieldCreKeeperAdapter(_keeperInit(1), fw);
        }
        vm.chainId(31337);
    }

    function _keeperInit(uint64 selector) internal view returns (VeriYieldCreKeeperAdapter.Init memory) {
        return VeriYieldCreKeeperAdapter.Init({
            keeper: address(keeper),
            guardianModule: address(module),
            timelock: timelock,
            chainSelector: selector,
            workflowId: keccak256("veriyield.cre.keeper.multichain"),
            workflowName: "veriyield-keeper",
            workflowOwner: owner
        });
    }

    function _rebalancer(ChainConfig.Config memory cfg, uint8 mode, address seq)
        internal
        returns (VeriYieldCreRebalancerAdapter)
    {
        address[] memory fw = new address[](1);
        fw[0] = cfg.creForwarder;
        return new VeriYieldCreRebalancerAdapter(
            VeriYieldCreRebalancerAdapter.Init({
                vault: address(vault),
                strategy: address(strategy),
                guard: address(guard),
                guardianModule: address(module),
                timelock: timelock,
                priceFeed: address(feed),
                sequencerFeed: seq,
                sequencerMode: mode,
                sequencerGracePeriod: 0,
                chainSelector: cfg.ccipChainSelector,
                workflowId: keccak256("veriyield.cre.rebalancer.multichain"),
                workflowName: "veriyield-rebalancer",
                workflowOwner: owner
            }),
            fw
        );
    }
}

contract GuardProbe {
    function check(uint256 chainId, bool broadcast, bool allow) external pure {
        MainnetGuard.assertBroadcastAllowed(chainId, broadcast, allow);
    }
}
