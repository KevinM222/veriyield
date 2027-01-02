// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {Reporter} from "../src/Reporter.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";
import {VeriYieldCreRebalancerAdapter} from "../src/VeriYieldCreRebalancerAdapter.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @dev Base Sepolia block 72,539,000. Same pin as `PRE_SHUTDOWN_FORK_BLOCK`.
uint256 constant REDEPLOY_V2_FORK_BLOCK = 72_539_000;

/// @notice Fork-only fresh v2 stack for Base Sepolia. Reuses the
/// {TestnetDeployer} sequence, then deploys {TestnetKeeper} and
/// {VeriYieldCreKeeperAdapter} and grants the keeper on timelock 72.
///
/// Every actor and the CRE workflow tuple come from env, or from
/// {dryRunFor} in tests. Zero addresses revert. Chain 8453 reverts.
/// `--broadcast` reverts. No private key is read. The live dashboard
/// manifest `deployments/base-sepolia.json` is never written. The
/// candidate is `deployments/base-sepolia.v2.redeploy.json`.
///
/// `OWNER_SAFE` is Kevin's Safe (Dec 14). This file does not hardcode it.
/// Two-key shutdown is not enabled. Adding an allocator needs TL72 and the
/// guardian. Removing one needs either key.
contract RedeployV2Fresh is Script, TestnetDeployer {
    using Strings for address;
    using Strings for uint256;

    string public constant CANDIDATE_PATH = "./deployments/base-sepolia.v2.redeploy.json";
    string public constant LIVE_PATH = "./deployments/base-sepolia.json";
    string public constant NEXT_PATH = "./deployments/base-sepolia.next.json";
    string public constant V2_MONITOR_PATH = "./deployments/base-sepolia.v2.json";

    bytes32 public constant KEEPER_SALT = keccak256("veriyield.testnet.v2.fresh.keeper.setAllocator");

    /// @dev Same dry-run placeholders the adapter branch rejects. A real deploy
    /// uses the tuple `cre workflow deploy` prints.
    bytes32 public constant PLACEHOLDER_KEEPER_WORKFLOW_ID = keccak256("veriyield.cre.keeper.placeholder");
    bytes32 public constant PLACEHOLDER_RECEIVER_WORKFLOW_ID = keccak256("veriyield.cre.workflow.placeholder");
    address public constant PLACEHOLDER_WORKFLOW_OWNER = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    address public constant PLACEHOLDER_WORKFLOW_OWNER_B = 0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249;

    struct Actors {
        address ownerSafe;
        address guardian;
        address allocator;
        address proposer;
        address executor;
        address signer;
        address proposer2;
        bytes32 workflowId;
        string workflowName;
        address workflowOwner;
        bytes32 rebalancerWorkflowId;
        string rebalancerWorkflowName;
        address rebalancerWorkflowOwner;
    }

    Actors public actors;
    TestnetDeployment internal system;
    address public keeper;
    address public adapter;
    address public rebalancerAdapter;
    uint256 public forkBlock;
    bool public wroteCandidate;

    error BroadcastRefused();
    error ActorsRequired();
    error ZeroAddress();
    error ZeroWorkflow();
    error BadWorkflowName();
    error SimForwarderOwner();
    error PlaceholderWorkflow();
    error DuplicateActor();
    error DeployerKeptRole();
    error NotASafe(address owner);
    error SafeThreshold(uint256 threshold);
    error OwnerIsGuardian(address owner);
    error ManifestRefused();
    error NotWired();
    error LiveManifestChanged();

    function run() external {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (vm.envOr("VERIYIELD_WRITE_MANIFEST", false)) revert ManifestRefused();
        _run(_actorsFromEnv(), true);
    }

    /// @notice `true` always reverts. There is no send path and no key is read.
    function runAs(bool broadcasting) external {
        if (broadcasting || _broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (vm.envOr("VERIYIELD_WRITE_MANIFEST", false)) revert ManifestRefused();
        _run(_actorsFromEnv(), true);
    }

    /// @notice Test entry. Does not read env. Writes the candidate only when
    /// `writeCandidate` is true, and never writes the live dashboard file.
    function dryRunFor(Actors memory actors_, bool writeCandidate) external {
        _run(actors_, writeCandidate);
    }

    function candidatePath() external pure returns (string memory) {
        return CANDIDATE_PATH;
    }

    function deployment() external view returns (TestnetDeployment memory) {
        return system;
    }

    /// @notice Re-check the post-setup role and ownership state. Tests call this
    /// after a dry-run. Reverts if the signer or deployer still holds a role.
    function assertFinalState() external view {
        _assertFinalState();
    }

    /// @notice Reject a zero owner, the guardian, an account with no code, and
    /// a Safe whose `getThreshold()` is below 2.
    /// @notice The guardian must not be either freshly deployed timelock.
    function requireGuardianNotTimelocks(address guardian_, address timelock48, address timelock72) public pure {
        if (guardian_ == address(0) || timelock48 == address(0) || timelock72 == address(0)) revert ZeroAddress();
        if (guardian_ == timelock48 || guardian_ == timelock72) revert DuplicateActor();
    }

    function requireSafeOwner(address owner, address guardian_) public view {
        if (owner == address(0)) revert ZeroAddress();
        if (owner == guardian_) revert OwnerIsGuardian(owner);
        if (owner.code.length == 0) revert NotASafe(owner);
        (bool ok, bytes memory data) = owner.staticcall(abi.encodeWithSignature("getThreshold()"));
        uint256 threshold = ok && data.length >= 32 ? abi.decode(data, (uint256)) : 0;
        if (threshold < 2) revert SafeThreshold(threshold);
    }

    function _run(Actors memory actors_, bool writeCandidate) internal {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(
                vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), REDEPLOY_V2_FORK_BLOCK
            );
        }
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);

        _requireActors(actors_);
        requireSafeOwner(actors_.ownerSafe, actors_.guardian);
        actors = actors_;
        forkBlock = block.number;

        string memory liveBefore = vm.readFile(LIVE_PATH);
        string memory nextBefore = _readIfPresent(NEXT_PATH);
        string memory v2Before = _readIfPresent(V2_MONITOR_PATH);

        _deployStack();
        _deployKeeperAndAdapter();
        _deployRebalancerAdapter();
        _grantKeeperAllocator();
        _assertFinalState();

        if (writeCandidate) {
            vm.writeFile(CANDIDATE_PATH, _candidateJson());
            wroteCandidate = true;
        }
        if (keccak256(bytes(vm.readFile(LIVE_PATH))) != keccak256(bytes(liveBefore))) revert LiveManifestChanged();
        _requireUnchanged(NEXT_PATH, nextBefore);
        _requireUnchanged(V2_MONITOR_PATH, v2Before);
        _log();
    }

    function _deployStack() internal {
        uint256 seed = TestnetConstants.SEED;
        _mint(actors.signer, seed);
        vm.startPrank(actors.signer);
        system = _deployFresh(actors.signer, seed);
        vm.stopPrank();
    }

    /// @dev Same order as {TestnetDeployer._deploy}, with proposer and executor
    /// taken from env instead of using the owner Safe as both.
    function _deployFresh(address actor, uint256 seed_) internal returns (TestnetDeployment memory d) {
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (seed_ == 0 || IERC20(TestnetConstants.USDC).balanceOf(actor) < seed_) revert SeedMissing();

        d.deployer = actor;
        d.ownerSafe = actors.ownerSafe;
        d.guardian = actors.guardian;
        d.allocator = actors.allocator;
        d.proposer2 = actors.proposer2;
        d.priceFeed = TestnetConstants.USDC_USD_FEED;

        (d.timelock48, d.timelock72) = _timelocksSplit(actor);
        requireGuardianNotTimelocks(actors.guardian, d.timelock48, d.timelock72);
        d.vault = address(new TestnetVault(TestnetConstants.USDC, actor, FACTORY_MARKER));
        d.guardianModule = _guardian(actors.ownerSafe, actors.guardian, d.vault, d.timelock48, d.timelock72, actor);
        _grantCanceller(d.timelock48, d.guardianModule, actor);
        _grantCanceller(d.timelock72, d.guardianModule, actor);

        d.sequencerBypass = address(new TestnetSequencerBypass());
        d.hook = address(
            new OracleDepositHook(
                d.vault,
                d.guardianModule,
                d.timelock48,
                d.priceFeed,
                d.sequencerBypass,
                TestnetConstants.DEPOSIT_CAP,
                true,
                true
            )
        );
        GuardianModule(d.guardianModule).setHook(d.hook);
        GuardianModule(d.guardianModule).close();

        d.strategy = address(
            new TestnetDirectAaveStrategy(
                d.vault, TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC, d.guardianModule
            )
        );
        d.reporter = address(new Reporter(d.vault));
        d.allocatorGuard =
            address(new AllocatorGuard(d.vault, d.guardianModule, d.timelock72, actors.allocator, d.strategy));
        AllocatorGuard(d.allocatorGuard).sealBootstrap();
        d.roleManager = address(
            new VeriYieldRoleManager(
                d.timelock72,
                d.timelock48,
                actor,
                d.guardianModule,
                d.allocatorGuard,
                d.reporter,
                TestnetConstants.USDC,
                FACTORY_MARKER
            )
        );
        _seedAndHandOff(d, seed_);
    }

    /// @dev Proposer and executor each receive both roles, matching the live
    /// v2 pattern where each timelock actor can schedule and execute. The
    /// signer is the constructor admin and renounces before handoff ends.
    function _timelocksSplit(address admin) internal returns (address tl48, address tl72) {
        address[] memory actors_ = _timelockActors();
        tl48 = address(new VeriYieldTimelock(TestnetConstants.DELAY, actors_, actors_, admin, TestnetConstants.DELAY));
        tl72 = address(new VeriYieldTimelock(TestnetConstants.DELAY, actors_, actors_, admin, TestnetConstants.DELAY));
    }

    function _timelockActors() internal view returns (address[] memory list) {
        uint256 count = 1;
        if (actors.executor != actors.proposer) count++;
        if (
            actors.proposer2 != address(0) && actors.proposer2 != actors.proposer && actors.proposer2 != actors.executor
        ) count++;
        list = new address[](count);
        list[0] = actors.proposer;
        uint256 n = 1;
        if (actors.executor != actors.proposer) {
            list[n] = actors.executor;
            n++;
        }
        if (
            actors.proposer2 != address(0) && actors.proposer2 != actors.proposer && actors.proposer2 != actors.executor
        ) {
            list[n] = actors.proposer2;
        }
    }

    /// @dev Adapter is deployed after vault, strategy, reporter, and guard.
    /// The workflow tuple is the env value. A zero id never reaches the constructor.
    function _deployKeeperAndAdapter() internal {
        vm.startPrank(actors.signer);
        keeper = address(new TestnetKeeper(system.vault, system.strategy, system.reporter, system.allocatorGuard));
        address[] memory forwarders = new address[](1);
        forwarders[0] = TestnetConstants.CRE_FORWARDER;
        adapter = address(
            new VeriYieldCreKeeperAdapter(
                VeriYieldCreKeeperAdapter.Init({
                    keeper: keeper,
                    guardianModule: system.guardianModule,
                    timelock: system.timelock72,
                    chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                    workflowId: actors.workflowId,
                    workflowName: actors.workflowName,
                    workflowOwner: actors.workflowOwner
                }),
                forwarders
            )
        );
        vm.stopPrank();
    }

    /// @dev Rebalancer adapter is deployed after the guard and the keeper adapter.
    /// It is not granted allocator. That `setAllocator` waits for Kevin.
    function _deployRebalancerAdapter() internal {
        vm.startPrank(actors.signer);
        address[] memory forwarders = new address[](1);
        forwarders[0] = TestnetConstants.CRE_FORWARDER;
        rebalancerAdapter = address(
            new VeriYieldCreRebalancerAdapter(
                VeriYieldCreRebalancerAdapter.Init({
                    vault: system.vault,
                    strategy: system.strategy,
                    guard: system.allocatorGuard,
                    guardianModule: system.guardianModule,
                    timelock: system.timelock72,
                    priceFeed: TestnetConstants.USDC_USD_FEED,
                    sequencerFeed: system.sequencerBypass,
                    sequencerMode: 1,
                    sequencerGracePeriod: 0,
                    chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                    workflowId: actors.rebalancerWorkflowId,
                    workflowName: actors.rebalancerWorkflowName,
                    workflowOwner: actors.rebalancerWorkflowOwner
                }),
                forwarders
            )
        );
        vm.stopPrank();
    }

    /// @dev Fresh-guard path: TL72 proposes the keeper, then the guardian confirms.
    /// Fork-only: prank the proposer, warp the delay, prank the executor, then
    /// prank the guardian. Nothing is sent. Live v1/v2 guards still use the old
    /// one-key `setAllocator(keeper, true)` until those stacks are replaced.
    function _grantKeeperAllocator() internal {
        _scheduleKeeperPropose();
        _executeKeeperPropose();
        _confirmKeeperAllocator();
    }

    function _scheduleKeeperPropose() internal {
        TimelockController tl = TimelockController(payable(system.timelock72));
        uint256 delay = tl.getMinDelay();
        vm.prank(actors.proposer);
        tl.schedule(
            system.allocatorGuard,
            0,
            abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper)),
            bytes32(0),
            KEEPER_SALT,
            delay
        );
    }

    function _executeKeeperPropose() internal {
        vm.warp(block.timestamp + TimelockController(payable(system.timelock72)).getMinDelay());
        vm.prank(actors.executor);
        TimelockController(payable(system.timelock72)).execute(
            system.allocatorGuard,
            0,
            abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper)),
            bytes32(0),
            KEEPER_SALT
        );
    }

    function _confirmKeeperAllocator() internal {
        vm.prank(actors.guardian);
        AllocatorGuard(system.allocatorGuard).confirmAllocator(keeper);
    }

    function _assertFinalState() internal view {
        TestnetVault vault = TestnetVault(system.vault);
        if (vault.roles(actors.signer) != 0) revert DeployerKeptRole();
        if (vault.roles(system.deployer) != 0) revert DeployerKeptRole();
        if (vault.roles(system.timelock72) != VaultRoles.TL72_ROLES) revert NotWired();
        if (vault.roles(system.timelock48) != VaultRoles.TL48_ROLES) revert NotWired();
        if (vault.roles(system.allocatorGuard) != VaultRoles.ALLOCATOR_ROLES) revert NotWired();
        if (vault.roles(system.reporter) != VaultRoles.REPORTER_ROLES) revert NotWired();
        if (vault.roles(system.guardianModule) != VaultRoles.GUARDIAN_ROLES) revert NotWired();
        if (vault.role_manager() != system.roleManager) revert NotWired();
        if (GuardianModule(system.guardianModule).OWNER_SAFE() != actors.ownerSafe) revert NotWired();
        if (GuardianModule(system.guardianModule).guardian() != actors.guardian) revert NotWired();
        if (GuardianModule(system.guardianModule).twoKeyShutdown()) revert NotWired();
        if (!AllocatorGuard(system.allocatorGuard).allocators(actors.allocator)) revert NotWired();
        if (!AllocatorGuard(system.allocatorGuard).allocators(keeper)) revert NotWired();
        if (AllocatorGuard(system.allocatorGuard).allocators(adapter)) revert NotWired();
        if (AllocatorGuard(system.allocatorGuard).allocators(rebalancerAdapter)) revert NotWired();
        if (VeriYieldCreRebalancerAdapter(payable(rebalancerAdapter)).GUARD() != system.allocatorGuard) revert NotWired();
        if (VeriYieldCreRebalancerAdapter(payable(rebalancerAdapter)).STRATEGY() != system.strategy) revert NotWired();
        if (!VeriYieldCreRebalancerAdapter(payable(rebalancerAdapter)).isForwarder(TestnetConstants.CRE_FORWARDER)) {
            revert NotWired();
        }
        if (VeriYieldCreRebalancerAdapter(payable(rebalancerAdapter)).isForwarder(TestnetConstants.CRE_SIM_FORWARDER)) {
            revert NotWired();
        }
        if (VeriYieldCreRebalancerAdapter(payable(rebalancerAdapter)).SEQUENCER_FEED() != system.sequencerBypass) {
            revert NotWired();
        }
        if (AllocatorGuard(system.allocatorGuard).bootstrapper() != address(0)) revert NotWired();
        if (VeriYieldCreKeeperAdapter(payable(adapter)).KEEPER() != keeper) revert NotWired();
        if (!VeriYieldCreKeeperAdapter(payable(adapter)).isForwarder(TestnetConstants.CRE_FORWARDER)) revert NotWired();
        if (VeriYieldCreKeeperAdapter(payable(adapter)).isForwarder(TestnetConstants.CRE_SIM_FORWARDER)) {
            revert NotWired();
        }
        _assertTimelock(system.timelock48);
        _assertTimelock(system.timelock72);
        if (TestnetDirectAaveStrategy(system.strategy).emergencyAdmin() != system.guardianModule) revert NotWired();
        if (OracleDepositHook(system.hook).GUARDIAN_MODULE() != system.guardianModule) revert NotWired();
        if (Reporter(system.reporter).VAULT() != system.vault) revert NotWired();
        if (VeriYieldRoleManager(system.roleManager).closed() == false) revert NotWired();
        if (vault.balanceOf(BaseConstants.BURN) < TestnetConstants.SEED) revert NotWired();
    }

    function _assertTimelock(address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), actors.signer)) revert DeployerKeptRole();
        if (tl.hasRole(tl.PROPOSER_ROLE(), actors.signer)) revert DeployerKeptRole();
        if (tl.hasRole(tl.EXECUTOR_ROLE(), actors.signer)) revert DeployerKeptRole();
        if (tl.hasRole(tl.CANCELLER_ROLE(), actors.signer)) revert DeployerKeptRole();
        if (!tl.hasRole(tl.PROPOSER_ROLE(), actors.proposer)) revert NotWired();
        if (!tl.hasRole(tl.EXECUTOR_ROLE(), actors.executor)) revert NotWired();
        if (!tl.hasRole(tl.CANCELLER_ROLE(), system.guardianModule)) revert NotWired();
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert NotWired();
        if (tl.getMinDelay() != TestnetConstants.DELAY) revert NotWired();
        if (!tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), timelock)) revert NotWired();
    }

    function _actorsFromEnv() internal view returns (Actors memory a) {
        a.ownerSafe = _requiredAddr("OWNER_SAFE");
        a.guardian = _requiredAddr("VERIYIELD_GUARDIAN");
        a.allocator = _requiredAddr("VERIYIELD_ALLOCATOR");
        a.proposer = _requiredAddr("VERIYIELD_PROPOSER");
        a.executor = _requiredAddr("VERIYIELD_EXECUTOR");
        a.signer = _requiredAddr("VERIYIELD_SIGNER");
        a.proposer2 = vm.envOr("VERIYIELD_PROPOSER2", address(0));
        a.workflowId = _requiredBytes32("CRE_KEEPER_WORKFLOW_ID");
        a.workflowName = _requiredName("CRE_KEEPER_WORKFLOW_NAME");
        a.workflowOwner = _requiredAddr("CRE_KEEPER_WORKFLOW_OWNER");
        a.rebalancerWorkflowId = _requiredBytes32("CRE_REBALANCER_WORKFLOW_ID");
        a.rebalancerWorkflowName = _requiredName("CRE_REBALANCER_WORKFLOW_NAME");
        a.rebalancerWorkflowOwner = _requiredAddr("CRE_REBALANCER_WORKFLOW_OWNER");
    }

    function _requireActors(Actors memory a) internal pure {
        if (
            a.ownerSafe == address(0) || a.guardian == address(0) || a.allocator == address(0)
                || a.proposer == address(0) || a.executor == address(0) || a.signer == address(0)
                || a.workflowOwner == address(0)
        ) revert ZeroAddress();
        _requireWorkflow(a.workflowId, a.workflowName, a.workflowOwner);
        _requireWorkflow(a.rebalancerWorkflowId, a.rebalancerWorkflowName, a.rebalancerWorkflowOwner);
        if (a.rebalancerWorkflowOwner == address(0)) revert ZeroAddress();
        if (a.ownerSafe == a.guardian || a.ownerSafe == a.allocator || a.guardian == a.allocator) {
            revert DuplicateActor();
        }
        if (
            a.signer == a.ownerSafe || a.signer == a.guardian || a.signer == a.allocator || a.signer == a.proposer
                || a.signer == a.executor
        ) revert DuplicateActor();
        if (a.proposer2 != address(0)) {
            if (
                a.proposer2 == a.signer || a.proposer2 == a.ownerSafe || a.proposer2 == a.guardian
                    || a.proposer2 == a.allocator || a.proposer2 == a.proposer
            ) revert DuplicateActor();
        }
        if (a.workflowOwner == a.signer) revert DuplicateActor();
        if (a.rebalancerWorkflowOwner == a.signer) revert DuplicateActor();
    }

    function _requiredAddr(string memory key) internal view returns (address who) {
        if (!vm.envExists(key)) revert ActorsRequired();
        try vm.envAddress(key) returns (address parsed) {
            who = parsed;
        } catch {
            revert ActorsRequired();
        }
        if (who == address(0)) revert ZeroAddress();
    }

    /// @notice Fail closed on a missing, zero, whitespace-only, placeholder, or
    /// simulation-forwarder workflow tuple. Mirrors the adapter branch checks
    /// without changing that contract on this branch.
    function requireWorkflow(bytes32 id, string memory workflowName, address workflowOwner) public pure {
        _requireWorkflow(id, workflowName, workflowOwner);
    }

    function _requireWorkflow(bytes32 id, string memory workflowName, address workflowOwner) internal pure {
        if (id == bytes32(0) || workflowOwner == address(0)) revert ZeroWorkflow();
        if (!_hasWorkflowName(workflowName)) revert BadWorkflowName();
        if (workflowOwner == TestnetConstants.CRE_SIM_FORWARDER) revert SimForwarderOwner();
        if (
            id == PLACEHOLDER_KEEPER_WORKFLOW_ID || id == PLACEHOLDER_RECEIVER_WORKFLOW_ID
                || workflowOwner == PLACEHOLDER_WORKFLOW_OWNER || workflowOwner == PLACEHOLDER_WORKFLOW_OWNER_B
        ) revert PlaceholderWorkflow();
    }

    function _hasWorkflowName(string memory workflowName) internal pure returns (bool) {
        bytes memory raw = bytes(workflowName);
        if (raw.length == 0) return false;
        for (uint256 i = 0; i < raw.length; ++i) {
            if (raw[i] != 0x20) return true;
        }
        return false;
    }

    function _requiredName(string memory key) internal view returns (string memory value) {
        if (!vm.envExists(key)) revert ActorsRequired();
        try vm.envString(key) returns (string memory parsed) {
            value = parsed;
        } catch {
            revert ActorsRequired();
        }
        if (!_hasWorkflowName(value)) revert BadWorkflowName();
    }

    function _requiredBytes32(string memory key) internal view returns (bytes32 value) {
        if (!vm.envExists(key)) revert ActorsRequired();
        try vm.envBytes32(key) returns (bytes32 parsed) {
            value = parsed;
        } catch {
            revert ActorsRequired();
        }
        if (value == bytes32(0)) revert ZeroWorkflow();
    }

    function _candidateJson() internal view returns (string memory json) {
        json = '{"kind":"base-sepolia-v2-redeploy","chainId":84532,"broadcast":false';
        json = _pair(json, "usdc", TestnetConstants.USDC);
        json = _pair(json, "vault", system.vault);
        json = _pair(json, "strategy", system.strategy);
        json = _pair(json, "hook", system.hook);
        json = _pair(json, "sequencerBypass", system.sequencerBypass);
        json = _pair(json, "guardianModule", system.guardianModule);
        json = _pair(json, "allocatorGuard", system.allocatorGuard);
        json = _pair(json, "reporter", system.reporter);
        json = _pair(json, "roleManager", system.roleManager);
        json = _pair(json, "timelock48", system.timelock48);
        json = _pair(json, "timelock72", system.timelock72);
        json = _pair(json, "keeper", keeper);
        json = _pair(json, "keeperAdapter", adapter);
        json = _pair(json, "rebalancerAdapter", rebalancerAdapter);
        json = _pair(json, "owner", actors.ownerSafe);
        json = _pair(json, "guardian", actors.guardian);
        json = _pair(json, "allocator", actors.allocator);
        json = _pair(json, "proposer", actors.proposer);
        json = _pair(json, "executor", actors.executor);
        json = _pair(json, "signer", actors.signer);
        json = _pair(json, "deployer", system.deployer);
        json = _pair(json, "workflowOwner", actors.workflowOwner);
        json = string.concat(
            json,
            ',"note":"candidate fresh v2 redeploy on Base Sepolia; not broadcast; does not replace deployments/base-sepolia.json"}'
        );
    }

    function _pair(string memory json, string memory key, address who) internal pure returns (string memory) {
        return string.concat(json, ',"', key, '":"', who.toHexString(), '"');
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert SeedMissing();
    }

    function _readIfPresent(string memory path) internal view returns (string memory) {
        try vm.readFile(path) returns (string memory data) {
            return data;
        } catch {
            return "";
        }
    }

    function _requireUnchanged(string memory path, string memory before) internal view {
        if (bytes(before).length == 0) return;
        if (keccak256(bytes(vm.readFile(path))) != keccak256(bytes(before))) revert LiveManifestChanged();
    }

    function _log() internal view {
        console2.log("fork block", forkBlock);
        console2.log("chain", block.chainid);
        console2.log("owner safe", actors.ownerSafe);
        console2.log("guardian", actors.guardian);
        console2.log("allocator", actors.allocator);
        console2.log("proposer", actors.proposer);
        console2.log("executor", actors.executor);
        console2.log("signer", actors.signer);
        console2.log("vault", system.vault);
        console2.log("strategy", system.strategy);
        console2.log("hook", system.hook);
        console2.log("guardian module", system.guardianModule);
        console2.log("allocator guard", system.allocatorGuard);
        console2.log("reporter", system.reporter);
        console2.log("timelock48", system.timelock48);
        console2.log("timelock72", system.timelock72);
        console2.log("keeper", keeper);
        console2.log("keeper adapter", adapter);
        console2.log("rebalancer adapter", rebalancerAdapter);
        console2.log("candidate", CANDIDATE_PATH);
        console2.log("live manifest unchanged");
        console2.log("no broadcast");
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
