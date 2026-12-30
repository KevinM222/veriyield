// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {TestnetDeployer, TestnetDeployment, FreshConfig} from "../src/testnet/TestnetDeployer.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetFeeFactory} from "../src/testnet/TestnetFeeFactory.sol";
import {TestnetFeeStrategy} from "../src/testnet/TestnetFeeStrategy.sol";
import {TokenizedStrategy} from "@tokenized-strategy/TokenizedStrategy.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {ThresholdSafe} from "../test/mocks/ThresholdSafe.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";

/// @notice Parameterized testnet full-stack deploy. Dry-run by default.
/// Broadcast is allowed only on a testnet chain id and only when
/// `VERIYIELD_FULL_STACK=true`. Mainnet chain ids always revert.
/// Writes `deployments/<name>.candidate.json` and never the live Base Sepolia file.
contract DeployFullStack is Script, TestnetDeployer {
    error BroadcastRefused();
    error TestnetKeyRequired();
    error FundFailed();

    function run() external returns (TestnetDeployment memory system) {
        bool broadcasting =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        uint256 chainId = vm.getChainId();
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        if (!broadcasting && !ChainConfig.isTestnet(chainId) && chainId != 31337) {
            _forkSelected();
            chainId = vm.getChainId();
        }
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        if (!ChainConfig.isTestnet(chainId) && chainId != 31337) revert WrongChain(chainId);
        MainnetGuard.assertBroadcastAllowed(chainId, broadcasting, false);
        if (broadcasting && !vm.envOr("VERIYIELD_FULL_STACK", false)) revert BroadcastRefused();

        ChainConfig.Config memory cfg =
            chainId == 31337 ? ChainConfig.baseSepolia() : ChainConfig.forChain(chainId);
        address owner = vm.envOr("VERIYIELD_OWNER", address(0));
        if (owner == address(0)) owner = address(new ThresholdSafe(2));
        address guardian = vm.envOr("VERIYIELD_GUARDIAN", makeAddr("guardian"));
        address allocator = vm.envOr("VERIYIELD_ALLOCATOR", makeAddr("allocator"));
        address proposer2 = vm.envOr("VERIYIELD_PROPOSER2", makeAddr("proposer2"));

        address payer;
        if (broadcasting) {
            uint256 key = _broadcastKey();
            payer = vm.addr(key);
            vm.startBroadcast(key);
            system = _deployAndEnable(payer, owner, guardian, allocator, proposer2, cfg, true);
            vm.stopBroadcast();
        } else {
            payer = makeAddr("fullstack-deployer");
            _mint(cfg.usdc, payer, 100e6);
            vm.startPrank(payer);
            system = _deployAndEnable(payer, owner, guardian, allocator, proposer2, cfg, false);
            vm.stopPrank();
        }
        _writeCandidate(cfg, system);
    }

    function _deployAndEnable(
        address payer,
        address owner,
        address guardian,
        address allocator,
        address proposer2,
        ChainConfig.Config memory cfg,
        bool broadcasting
    ) internal returns (TestnetDeployment memory system) {
        FreshConfig memory fresh;
        system = _deploy(payer, owner, guardian, allocator, 10e6, proposer2, fresh);
        address fee = _deployFee(payer, owner, system);
        _enableKeeper(payer, owner, guardian, system, fee, broadcasting);
        cfg;
    }

    function _deployFee(address payer, address owner, TestnetDeployment memory system) internal returns (address fee) {
        TestnetFeeFactory factory = new TestnetFeeFactory();
        TokenizedStrategy impl = new TokenizedStrategy(address(factory));
        TestnetFeeStrategy lender = new TestnetFeeStrategy(address(impl), system.vault, payer);
        fee = address(lender);
        IStrategyControl(fee).setPerformanceFee(BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        IStrategyControl(fee).setPerformanceFeeRecipient(owner);
        StrategyManagerLock lock = new StrategyManagerLock(system.timelock72, payer, system.guardianModule);
        IStrategyControl(fee).setPendingManagement(address(lock));
        lock.commitStrategy(fee);
        lock.acceptManagement();
        lock.close();
        TestnetVault(system.vault).add_strategy(fee, false);
        console2.log("fee strategy", fee);
    }

    function _enableKeeper(
        address payer,
        address owner,
        address guardian,
        TestnetDeployment memory system,
        address fee,
        bool broadcasting
    ) internal {
        TestnetKeeper keeper = new TestnetKeeper(system.vault, fee, system.reporter, system.allocatorGuard);
        TimelockController tl = TimelockController(payable(system.timelock72));
        bytes memory propose = abi.encodeCall(AllocatorGuard.proposeAllocator, (address(keeper)));
        bytes32 salt = keccak256("veriyield.fullstack.keeper");
        tl.schedule(system.allocatorGuard, 0, propose, bytes32(0), salt, tl.getMinDelay());
        // Simulation can skip the delay and impersonate owner/guardian.
        // A broadcast must wait for the real delay and must not warp or prank.
        if (!broadcasting) {
            vm.warp(block.timestamp + tl.getMinDelay());
        }
        tl.execute(system.allocatorGuard, 0, propose, bytes32(0), salt);
        if (!broadcasting) {
            vm.stopPrank();
            vm.prank(owner);
        }
        GuardianModule(system.guardianModule).enableTwoKeyShutdown();
        if (!broadcasting) {
            vm.prank(guardian);
        }
        AllocatorGuard(system.allocatorGuard).confirmAllocator(address(keeper));
        if (!broadcasting) {
            vm.startPrank(payer);
        }
        console2.log("vault", system.vault);
        console2.log("keeper", address(keeper));
        console2.log("hook", system.hook);
    }

    function _forkSelected() internal {
        uint256 want = vm.envOr("VERIYIELD_CHAIN_ID", uint256(84532));
        if (want == 84532) vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        else if (want == 421614) {
            vm.createSelectFork(vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string("https://sepolia-rollup.arbitrum.io/rpc")));
        } else if (want == 11155420) {
            vm.createSelectFork(vm.envOr("OPTIMISM_SEPOLIA_RPC_URL", string("https://sepolia.optimism.io")));
        } else if (want == 11155111) {
            vm.createSelectFork(vm.envOr("ETHEREUM_SEPOLIA_RPC_URL", string("https://ethereum-sepolia.publicnode.com")));
        } else if (want == 43113) {
            vm.createSelectFork(vm.envOr("FUJI_RPC_URL", string("https://avalanche-fuji-c-chain-rpc.publicnode.com")));
        } else if (want == 80002) {
            vm.createSelectFork(vm.envOr("AMOY_RPC_URL", string("https://polygon-amoy-bor-rpc.publicnode.com")));
        } else revert WrongChain(want);
    }

    function _mint(address token, address to, uint256 amount) internal {
        (bool ok,) = token.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok || IERC20(token).balanceOf(to) < amount) revert FundFailed();
    }

    function _broadcastKey() internal view returns (uint256 key) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) revert TestnetKeyRequired();
        key = vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY");
        if (key == 0) revert TestnetKeyRequired();
    }

    function _writeCandidate(ChainConfig.Config memory cfg, TestnetDeployment memory system) internal {
        string memory path = string.concat("./deployments/", cfg.name, ".candidate.json");
        if (keccak256(bytes(cfg.name)) == keccak256("base-sepolia")) {
            path = "./deployments/base-sepolia.candidate.json";
        }
        string memory json = string.concat(
            '{"chainId":',
            vm.toString(cfg.chainId),
            ',"name":"',
            cfg.name,
            '","status":"planned","vault":"',
            vm.toString(system.vault),
            '","guard":"',
            vm.toString(system.allocatorGuard),
            '","strategy":"',
            vm.toString(system.strategy),
            '","usdc":"',
            vm.toString(cfg.usdc),
            '","note":"candidate only; live manifests are not overwritten"}'
        );
        vm.writeFile(path, json);
        console2.log("candidate", path);
    }
}
