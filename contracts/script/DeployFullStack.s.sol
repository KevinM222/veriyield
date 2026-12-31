// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {stdStorage, StdStorage} from "forge-std/StdStorage.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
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
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {ThresholdSafe} from "../test/mocks/ThresholdSafe.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";

/// @notice Parameterized testnet full-stack deploy. Dry-run by default.
/// Broadcast is allowed only on a testnet chain id and only when
/// `VERIYIELD_FULL_STACK=true`. Mainnet chain ids always revert.
/// Writes `deployments/<name>.candidate.json` and never a live manifest.
/// `VERIYIELD_MANIFEST` must end in `.candidate.json` and must not be a path listed in `index.json`.
///
/// Simulation runs every step, including the timelock delay, in one process.
/// A broadcast cannot warp and cannot impersonate another key, so it is split:
/// `deploy` (deployer), `schedule` (owner), `post-delay` (owner), `confirm` (guardian).
/// `VERIYIELD_FULL_STACK_PHASE=all` on a broadcast reverts.
contract DeployFullStack is Script, TestnetDeployer {
    using stdJson for string;
    using stdStorage for StdStorage;

    bytes32 public constant KEEPER_SALT = keccak256("veriyield.fullstack.keeper");

    error BroadcastRefused();
    error TestnetKeyRequired();
    error FundFailed();
    error BadPhase(string phase);
    error SplitBroadcast();
    error DelayPending(uint256 readyAt);
    error WrongSigner(address expected, address actual);
    error CandidateRequired();
    error NotReady();
    error BadCandidatePath(string path);
    error AmoySkipped();

    string internal manifestOverride;

    struct Candidate {
        address vault;
        address guard;
        address strategy;
        address keeper;
        address guardianModule;
        address timelock72;
        address owner;
        address guardian;
        address fee;
    }

    function run() external returns (TestnetDeployment memory system) {
        bool broadcasting =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        string memory phase =
            vm.envOr("VERIYIELD_FULL_STACK_PHASE", broadcasting ? string("deploy") : string("all"));
        return runPhase(phase);
    }

    /// @notice Run one phase against an explicit candidate path. Tests use this
    /// so parallel cases do not share `VERIYIELD_MANIFEST`.
    function runPhaseTo(string memory phase, string memory manifest) public returns (TestnetDeployment memory system) {
        manifestOverride = manifest;
        return runPhase(phase);
    }

    /// @notice Run one phase. Tests call this so they do not depend on process env.
    function runPhase(string memory phase) public returns (TestnetDeployment memory system) {
        bool broadcasting =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        uint256 chainId = _ready(broadcasting);
        _requireCandidatePath(_candidatePath());
        if (broadcasting && keccak256(bytes(phase)) == keccak256("all")) revert SplitBroadcast();
        ChainConfig.Config memory cfg = chainId == 31337 ? ChainConfig.baseSepolia() : ChainConfig.forChain(chainId);
        bytes32 which = keccak256(bytes(phase));
        if (which == keccak256("all")) {
            system = _simulateAll(cfg);
        } else if (which == keccak256("deploy")) {
            system = _phaseDeploy(cfg, broadcasting);
        } else if (which == keccak256("schedule")) {
            _phaseSchedule(broadcasting);
        } else if (which == keccak256("post-delay")) {
            _phasePostDelay(broadcasting);
        } else if (which == keccak256("confirm")) {
            _phaseConfirm(broadcasting);
        } else {
            revert BadPhase(phase);
        }
    }

    function _ready(bool broadcasting) internal returns (uint256 chainId) {
        chainId = vm.getChainId();
        // Amoy has no Aave v3. Skip it even when the RPC already selected 80002.
        if (chainId == 80002 || vm.envOr("VERIYIELD_CHAIN_ID", uint256(0)) == 80002) revert AmoySkipped();
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        // A plain `forge script` starts on 31337, where the testnet USDC has no code.
        // Dry-run forks Base Sepolia unless the caller already selected a testnet.
        if (!broadcasting && !ChainConfig.isTestnet(chainId)) {
            _forkSelected();
            chainId = vm.getChainId();
        }
        if (chainId == 80002) revert AmoySkipped();
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        if (!ChainConfig.isTestnet(chainId)) revert WrongChain(chainId);
        MainnetGuard.assertBroadcastAllowed(chainId, broadcasting, false);
        if (broadcasting && !vm.envOr("VERIYIELD_FULL_STACK", false)) revert BroadcastRefused();
    }

    function _simulateAll(ChainConfig.Config memory cfg) internal returns (TestnetDeployment memory system) {
        address owner = vm.envOr("VERIYIELD_OWNER", address(0));
        if (owner == address(0)) owner = address(new ThresholdSafe(2));
        address guardian = vm.envOr("VERIYIELD_GUARDIAN", makeAddr("guardian"));
        address allocator = vm.envOr("VERIYIELD_ALLOCATOR", makeAddr("allocator"));
        address proposer2 = vm.envOr("VERIYIELD_PROPOSER2", makeAddr("proposer2"));
        address payer = makeAddr("fullstack-deployer");
        _mint(cfg.usdc, payer, 100e6);
        vm.startPrank(payer);
        system = _deployStack(payer, owner, guardian, allocator, proposer2);
        address fee = _deployFee(payer, owner, system);
        address keeper = address(new TestnetKeeper(system.vault, fee, system.reporter, system.allocatorGuard));
        vm.stopPrank();

        _writeCandidate(cfg, system, fee, keeper, owner, guardian);
        Candidate memory c = _readCandidate();
        TimelockController tl = TimelockController(payable(system.timelock72));
        (address[3] memory targets, bytes[3] memory data, bytes32[3] memory salts) = _ownerCalls(c);
        uint256 delay = tl.getMinDelay();
        for (uint256 i; i < 3; ++i) {
            vm.prank(owner);
            tl.schedule(targets[i], 0, data[i], bytes32(0), salts[i], delay);
        }
        vm.warp(block.timestamp + tl.getMinDelay());
        for (uint256 i; i < 3; ++i) {
            vm.prank(owner);
            tl.execute(targets[i], 0, data[i], bytes32(0), salts[i]);
        }
        vm.prank(owner);
        GuardianModule(system.guardianModule).enableTwoKeyShutdown();
        vm.prank(guardian);
        AllocatorGuard(system.allocatorGuard).confirmAllocator(keeper);
        console2.log("vault", system.vault);
        console2.log("keeper", keeper);
        console2.log("hook", system.hook);
    }

    function _phaseDeploy(ChainConfig.Config memory cfg, bool broadcasting)
        internal
        returns (TestnetDeployment memory system)
    {
        address owner = vm.envOr("VERIYIELD_OWNER", address(0));
        address guardian = vm.envOr("VERIYIELD_GUARDIAN", address(0));
        address allocator = vm.envOr("VERIYIELD_ALLOCATOR", address(0));
        address proposer2 = vm.envOr("VERIYIELD_PROPOSER2", address(0));
        if (broadcasting && (owner == address(0) || guardian == address(0) || allocator == address(0))) {
            revert CandidateRequired();
        }
        if (owner == address(0)) owner = address(new ThresholdSafe(2));
        if (guardian == address(0)) guardian = makeAddr("guardian");
        if (allocator == address(0)) allocator = makeAddr("allocator");
        if (proposer2 == address(0) && !broadcasting) proposer2 = makeAddr("proposer2");

        address payer;
        address fee;
        address keeper;
        if (broadcasting) {
            uint256 key = _broadcastKey("VERIYIELD_TESTNET_PRIVATE_KEY");
            payer = vm.addr(key);
            vm.startBroadcast(key);
            system = _deployStack(payer, owner, guardian, allocator, proposer2);
            fee = _deployFee(payer, owner, system);
            keeper = address(new TestnetKeeper(system.vault, fee, system.reporter, system.allocatorGuard));
            vm.stopBroadcast();
        } else {
            payer = makeAddr("fullstack-deployer");
            _mint(cfg.usdc, payer, 100e6);
            vm.startPrank(payer);
            system = _deployStack(payer, owner, guardian, allocator, proposer2);
            fee = _deployFee(payer, owner, system);
            keeper = address(new TestnetKeeper(system.vault, fee, system.reporter, system.allocatorGuard));
            vm.stopPrank();
        }
        _writeCandidate(cfg, system, fee, keeper, owner, guardian);
        console2.log("phase deploy");
        console2.log("keeper", keeper);
        console2.log("next phase schedule, owner key");
    }

    function _phaseSchedule(bool broadcasting) internal {
        Candidate memory c = _readCandidate();
        TimelockController tl = TimelockController(payable(c.timelock72));
        (address[3] memory targets, bytes[3] memory data, bytes32[3] memory salts) = _ownerCalls(c);
        _sendAs(broadcasting, c.owner, "VERIYIELD_OWNER_PRIVATE_KEY");
        uint256 readyAt;
        for (uint256 i; i < 3; ++i) {
            bytes32 id = tl.hashOperation(targets[i], 0, data[i], bytes32(0), salts[i]);
            if (!tl.isOperation(id)) {
                tl.schedule(targets[i], 0, data[i], bytes32(0), salts[i], tl.getMinDelay());
            }
            readyAt = tl.getTimestamp(id);
        }
        _stopSend(broadcasting);
        console2.log("phase schedule");
        console2.log("readyAt", readyAt);
        console2.log("next phase post-delay, owner key");
    }

    function _phasePostDelay(bool broadcasting) internal {
        Candidate memory c = _readCandidate();
        TimelockController tl = TimelockController(payable(c.timelock72));
        (address[3] memory targets, bytes[3] memory data, bytes32[3] memory salts) = _ownerCalls(c);
        uint256 readyAt;
        for (uint256 i; i < 3; ++i) {
            bytes32 id = tl.hashOperation(targets[i], 0, data[i], bytes32(0), salts[i]);
            if (!tl.isOperation(id)) revert NotReady();
            uint256 opReady = tl.getTimestamp(id);
            if (opReady > readyAt) readyAt = opReady;
        }
        if (block.timestamp < readyAt) revert DelayPending(readyAt);

        _sendAs(broadcasting, c.owner, "VERIYIELD_OWNER_PRIVATE_KEY");
        for (uint256 i; i < 3; ++i) {
            bytes32 id = tl.hashOperation(targets[i], 0, data[i], bytes32(0), salts[i]);
            if (!tl.isOperationDone(id)) {
                tl.execute(targets[i], 0, data[i], bytes32(0), salts[i]);
            }
        }
        if (!GuardianModule(c.guardianModule).twoKeyShutdown()) {
            GuardianModule(c.guardianModule).enableTwoKeyShutdown();
        }
        _stopSend(broadcasting);
        console2.log("phase post-delay");
        console2.log("next phase confirm, guardian key");
    }

    function _phaseConfirm(bool broadcasting) internal {
        Candidate memory c = _readCandidate();
        if (AllocatorGuard(c.guard).allocators(c.keeper)) {
            console2.log("already-enabled");
            console2.log(c.keeper);
            return;
        }
        _sendAs(broadcasting, c.guardian, "VERIYIELD_GUARDIAN_PRIVATE_KEY");
        AllocatorGuard(c.guard).confirmAllocator(c.keeper);
        _stopSend(broadcasting);
        console2.log("phase confirm");
        console2.log("keeper", c.keeper);
    }

    function _deployStack(
        address payer,
        address owner,
        address guardian,
        address allocator,
        address proposer2
    ) internal returns (TestnetDeployment memory system) {
        FreshConfig memory fresh;
        system = _deploy(payer, owner, guardian, allocator, 10e6, proposer2, fresh);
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
        console2.log("fee strategy", fee);
    }

    function _ownerCalls(Candidate memory c)
        internal
        pure
        returns (address[3] memory targets, bytes[3] memory data, bytes32[3] memory salts)
    {
        targets[0] = c.guard;
        data[0] = abi.encodeCall(AllocatorGuard.proposeAllocator, (c.keeper));
        salts[0] = KEEPER_SALT;
        targets[1] = c.vault;
        data[1] = abi.encodeCall(TestnetVault.add_strategy, (c.fee, false));
        salts[1] = keccak256("veriyield.fullstack.fee");
        targets[2] = c.vault;
        data[2] = abi.encodeCall(TestnetVault.update_max_debt_for_strategy, (c.fee, BaseConstants.AAVE_CAP_ABS));
        salts[2] = keccak256("veriyield.fullstack.fee-debt");
    }

    function _sendAs(bool broadcasting, address expected, string memory keyEnv) internal {
        if (broadcasting) {
            uint256 key = _broadcastKey(vm.envExists(keyEnv) ? keyEnv : "VERIYIELD_TESTNET_PRIVATE_KEY");
            address actual = vm.addr(key);
            if (actual != expected) revert WrongSigner(expected, actual);
            vm.startBroadcast(key);
        } else {
            vm.startPrank(expected);
        }
    }

    function _stopSend(bool broadcasting) internal {
        if (broadcasting) vm.stopBroadcast();
        else vm.stopPrank();
    }

    function _candidatePath() internal view returns (string memory) {
        if (bytes(manifestOverride).length != 0) return manifestOverride;
        string memory overridePath = vm.envOr("VERIYIELD_MANIFEST", string(""));
        if (bytes(overridePath).length != 0) return overridePath;
        uint256 chainId = vm.getChainId();
        string memory name = chainId == 31337 ? string("base-sepolia") : ChainConfig.forChain(chainId).name;
        if (keccak256(bytes(name)) == keccak256("base-sepolia")) {
            return "./deployments/base-sepolia.candidate.json";
        }
        return string.concat("./deployments/", name, ".candidate.json");
    }

    /// @dev Candidate writes stay on `*.candidate.json`. A live index path is refused
    /// even if someone names it with a `./` prefix.
    function _requireCandidatePath(string memory path) internal {
        string memory resolved = _realPath(path);
        if (!_endsWith(resolved, ".candidate.json")) revert BadCandidatePath(path);
        string memory index = vm.readFile("./deployments/index.json");
        for (uint256 i; i < 14; ++i) {
            string memory listed = index.readString(string.concat(".chains[", vm.toString(i), "].manifestPath"));
            if (bytes(listed).length == 0) continue;
            if (_samePath(resolved, listed) || _samePath(resolved, _realPath(string.concat("./", listed)))) {
                revert BadCandidatePath(path);
            }
        }
    }

    /// @dev Resolve symlinks before the suffix check and the live-index check.
    function _realPath(string memory path) internal returns (string memory) {
        string[] memory cmd = new string[](3);
        cmd[0] = "realpath";
        cmd[1] = "-m";
        cmd[2] = path;
        return string(vm.ffi(cmd));
    }

    function _samePath(string memory a, string memory b) internal pure returns (bool) {
        if (keccak256(bytes(a)) == keccak256(bytes(b))) return true;
        if (keccak256(bytes(a)) == keccak256(bytes(string.concat("./", b)))) return true;
        if (keccak256(bytes(b)) == keccak256(bytes(string.concat("./", a)))) return true;
        return false;
    }

    function _endsWith(string memory value, string memory suffix) internal pure returns (bool) {
        bytes memory v = bytes(value);
        bytes memory s = bytes(suffix);
        if (v.length < s.length) return false;
        for (uint256 i; i < s.length; ++i) {
            if (v[v.length - s.length + i] != s[i]) return false;
        }
        return true;
    }

    function _readCandidate() internal view returns (Candidate memory c) {
        string memory path = _candidatePath();
        string memory json = vm.readFile(path);
        c.vault = json.readAddress(".vault");
        c.guard = json.readAddress(".guard");
        c.strategy = json.readAddress(".strategy");
        c.keeper = json.readAddress(".keeper");
        c.guardianModule = json.readAddress(".guardianModule");
        c.timelock72 = json.readAddress(".timelock72");
        c.owner = json.readAddress(".owner");
        c.guardian = json.readAddress(".guardian");
        c.fee = json.readAddress(".fee");
        if (c.keeper == address(0) || c.owner == address(0) || c.guardian == address(0)) revert CandidateRequired();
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
            // Amoy has no Aave v3. Full-stack deploy is skipped on purpose.
            revert AmoySkipped();
        } else revert WrongChain(want);
    }

    function _mint(address token, address to, uint256 amount) internal {
        if (IERC20(token).balanceOf(to) >= amount) return;
        (bool minted,) = token.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (minted && IERC20(token).balanceOf(to) >= amount) return;
        // Base Sepolia faucet USDC mints only from its owner. Other testnets
        // often expose an open mint. A storage write covers a fork token that ignores both.
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ownerMint,) = token.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        ownerMint;
        if (IERC20(token).balanceOf(to) >= amount) return;
        stdstore.target(token).sig("balanceOf(address)").with_key(to).checked_write(amount);
        if (IERC20(token).balanceOf(to) < amount) revert FundFailed();
    }

    function _broadcastKey(string memory envName) internal view returns (uint256 key) {
        if (!vm.envExists(envName)) revert TestnetKeyRequired();
        key = vm.envUint(envName);
        if (key == 0) revert TestnetKeyRequired();
    }

    function _writeCandidate(
        ChainConfig.Config memory cfg,
        TestnetDeployment memory system,
        address fee,
        address keeper,
        address owner,
        address guardian
    ) internal {
        string memory path = _candidatePath();
        cfg;
        string memory head = string.concat(
            '{"chainId":',
            vm.toString(cfg.chainId),
            ',"name":"',
            cfg.name,
            '","status":"planned","vault":"',
            vm.toString(system.vault),
            '","guard":"',
            vm.toString(system.allocatorGuard),
            '","strategy":"',
            vm.toString(system.strategy)
        );
        string memory mid = string.concat(
            '","fee":"',
            vm.toString(fee),
            '","keeper":"',
            vm.toString(keeper),
            '","guardianModule":"',
            vm.toString(system.guardianModule),
            '","timelock72":"',
            vm.toString(system.timelock72)
        );
        string memory tail = string.concat(
            '","owner":"',
            vm.toString(owner),
            '","guardian":"',
            vm.toString(guardian),
            '","usdc":"',
            vm.toString(cfg.usdc),
            '","note":"candidate only; live manifests are not overwritten"}'
        );
        vm.writeFile(path, string.concat(head, mid, tail));
        console2.log("candidate", path);
    }
}
