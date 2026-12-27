// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployer, TestnetDeployment} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {RedeployV2Fresh, REDEPLOY_V2_FORK_BLOCK} from "../script/RedeployV2Fresh.s.sol";
import {PRE_SHUTDOWN_FORK_BLOCK} from "./PreShutdownFork.sol";

interface ISafeSetupFresh {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;

    function getThreshold() external view returns (uint256);
}

interface ISafeProxyFactoryFresh {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

contract ThresholdStubFresh {
    uint256 internal immutable stored;

    constructor(uint256 threshold_) {
        stored = threshold_;
    }

    function getThreshold() external view returns (uint256) {
        return stored;
    }
}

/// @notice Fail-closed gates. No RPC.
contract RedeployV2FreshGuardTest is Test {
    RedeployV2Fresh internal script;

    function setUp() public {
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
        script = new RedeployV2Fresh();
    }

    function test_broadcastRefuses() public {
        vm.expectRevert(RedeployV2Fresh.BroadcastRefused.selector);
        script.runAs(true);
    }

    function test_mainnetIsBlockedBeforeAnyFork() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetDeployer.MainnetBlocked.selector);
        script.run();
    }

    function test_candidatePathIsStableAndIsNotTheLiveManifest() public view {
        assertEq(script.candidatePath(), "./deployments/base-sepolia.v2.redeploy.json");
        assertEq(script.CANDIDATE_PATH(), "./deployments/base-sepolia.v2.redeploy.json");
        assertEq(script.LIVE_PATH(), "./deployments/base-sepolia.json");
        assertEq(REDEPLOY_V2_FORK_BLOCK, PRE_SHUTDOWN_FORK_BLOCK);
        assertEq(REDEPLOY_V2_FORK_BLOCK, 72_539_000);
    }

    function test_requireSafeOwnerRejectsZeroGuardianEoaAndLowThreshold() public {
        address guardian = makeAddr("guard-guardian");
        vm.expectRevert(RedeployV2Fresh.ZeroAddress.selector);
        script.requireSafeOwner(address(0), guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployV2Fresh.OwnerIsGuardian.selector, guardian));
        script.requireSafeOwner(guardian, guardian);

        vm.expectRevert(abi.encodeWithSelector(RedeployV2Fresh.NotASafe.selector, address(0xBEEF)));
        script.requireSafeOwner(address(0xBEEF), guardian);

        ThresholdStubFresh one = new ThresholdStubFresh(1);
        vm.expectRevert(abi.encodeWithSelector(RedeployV2Fresh.SafeThreshold.selector, 1));
        script.requireSafeOwner(address(one), guardian);

        ThresholdStubFresh two = new ThresholdStubFresh(2);
        script.requireSafeOwner(address(two), guardian);
    }

    function test_workflowPreflightRejectsBlankSimAndPlaceholderTuples() public {
        RedeployV2Fresh fresh = script;
        address owner = makeAddr("fresh-workflow-owner");
        bytes32 id = keccak256("veriyield.sepolia.v2.keeper.dry-run");
        fresh.requireWorkflow(id, "veriyield-sepolia-v2-keeper", owner);

        vm.expectRevert(RedeployV2Fresh.ZeroWorkflow.selector);
        fresh.requireWorkflow(bytes32(0), "veriyield-sepolia-v2-keeper", owner);

        vm.expectRevert(RedeployV2Fresh.BadWorkflowName.selector);
        fresh.requireWorkflow(id, "   ", owner);

        vm.expectRevert(RedeployV2Fresh.SimForwarderOwner.selector);
        fresh.requireWorkflow(id, "veriyield-sepolia-v2-keeper", TestnetConstants.CRE_SIM_FORWARDER);

        bytes32 placeholderId = fresh.PLACEHOLDER_KEEPER_WORKFLOW_ID();
        address placeholderOwner = fresh.PLACEHOLDER_WORKFLOW_OWNER();
        vm.expectRevert(RedeployV2Fresh.PlaceholderWorkflow.selector);
        fresh.requireWorkflow(placeholderId, "veriyield-sepolia-v2-keeper", owner);

        vm.expectRevert(RedeployV2Fresh.PlaceholderWorkflow.selector);
        fresh.requireWorkflow(id, "veriyield-sepolia-v2-keeper", placeholderOwner);
    }

    function test_zeroWorkflowAndZeroActorRevert() public {
        vm.chainId(TestnetConstants.CHAIN_ID);
        ThresholdStubFresh safe = new ThresholdStubFresh(2);
        RedeployV2Fresh.Actors memory actors = _actors(address(safe));
        actors.workflowId = bytes32(0);
        vm.expectRevert(RedeployV2Fresh.ZeroWorkflow.selector);
        script.dryRunFor(actors, false);

        actors = _actors(address(safe));
        actors.guardian = address(0);
        vm.expectRevert(RedeployV2Fresh.ZeroAddress.selector);
        script.dryRunFor(actors, false);
    }

    function test_guardianCannotBeEitherTimelock() public {
        address guardian = makeAddr("fresh-guardian");
        address tl48 = makeAddr("fresh-tl48");
        address tl72 = makeAddr("fresh-tl72");
        script.requireGuardianNotTimelocks(guardian, tl48, tl72);

        vm.expectRevert(RedeployV2Fresh.DuplicateActor.selector);
        script.requireGuardianNotTimelocks(tl48, tl48, tl72);

        vm.expectRevert(RedeployV2Fresh.DuplicateActor.selector);
        script.requireGuardianNotTimelocks(tl72, tl48, tl72);

        vm.expectRevert(RedeployV2Fresh.ZeroAddress.selector);
        script.requireGuardianNotTimelocks(address(0), tl48, tl72);
    }

    function test_writeManifestFlagIsRefused() public {
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "true");
        vm.expectRevert(RedeployV2Fresh.ManifestRefused.selector);
        script.runAs(false);
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
    }

    function _actors(address safe) internal returns (RedeployV2Fresh.Actors memory actors) {
        actors.ownerSafe = safe;
        actors.guardian = makeAddr("fresh-guardian");
        actors.allocator = makeAddr("fresh-allocator");
        actors.proposer = makeAddr("fresh-proposer");
        actors.executor = makeAddr("fresh-executor");
        actors.signer = makeAddr("fresh-signer");
        actors.workflowId = keccak256("veriyield.sepolia.v2.keeper.dry-run");
        actors.workflowName = "veriyield-sepolia-v2-keeper";
        actors.workflowOwner = makeAddr("fresh-workflow-owner");
        actors.rebalancerWorkflowId = keccak256("veriyield.sepolia.v2.rebalancer.dry-run");
        actors.rebalancerWorkflowName = "veriyield-sepolia-v2-rebalancer";
        actors.rebalancerWorkflowOwner = makeAddr("fresh-rebalancer-workflow-owner");
    }
}

/// @notice Full fresh redeploy and role setup on the pinned Base Sepolia fork.
contract RedeployV2FreshForkTest is Test {
    using stdJson for string;

    address internal constant SAFE_SINGLETON = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant SAFE_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address internal constant SAFE_FALLBACK = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;

    function test_fork_freshRedeploySetsRolesAndLeavesLiveManifest() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), PRE_SHUTDOWN_FORK_BLOCK);
        assertEq(block.number, PRE_SHUTDOWN_FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        string memory liveBefore = vm.readFile("./deployments/base-sepolia.json");
        string memory nextBefore = vm.readFile("./deployments/base-sepolia.next.json");
        string memory v2Before = vm.readFile("./deployments/base-sepolia.v2.json");

        address ownerSafe = _deploySafe();
        RedeployV2Fresh script = new RedeployV2Fresh();
        RedeployV2Fresh.Actors memory actors = _actors(ownerSafe);
        script.dryRunFor(actors, true);

        TestnetDeployment memory system = script.deployment();
        TestnetVault vault = TestnetVault(system.vault);
        GuardianModule module = GuardianModule(system.guardianModule);
        AllocatorGuard guard = AllocatorGuard(system.allocatorGuard);
        TimelockController tl48 = TimelockController(payable(system.timelock48));
        TimelockController tl72 = TimelockController(payable(system.timelock72));

        assertEq(script.forkBlock(), PRE_SHUTDOWN_FORK_BLOCK);
        assertEq(module.OWNER_SAFE(), ownerSafe);
        assertEq(module.guardian(), actors.guardian);
        assertFalse(module.twoKeyShutdown());
        assertTrue(module.testnetMode());
        assertFalse(module.enforceSafeThreshold());
        assertEq(vault.roles(actors.signer), 0);
        assertEq(vault.roles(system.timelock72), VaultRoles.TL72_ROLES);
        assertEq(vault.roles(system.timelock48), VaultRoles.TL48_ROLES);
        assertEq(vault.roles(system.guardianModule), VaultRoles.GUARDIAN_ROLES);
        assertEq(vault.roles(system.allocatorGuard), VaultRoles.ALLOCATOR_ROLES);
        assertEq(vault.roles(system.reporter), VaultRoles.REPORTER_ROLES);
        assertTrue(guard.allocators(actors.allocator));
        assertTrue(guard.allocators(script.keeper()));
        assertFalse(guard.allocators(script.adapter()));
        assertFalse(guard.allocators(script.rebalancerAdapter()));
        assertEq(VeriYieldCreKeeperAdapter(payable(script.adapter())).KEEPER(), script.keeper());

        assertFalse(tl48.hasRole(tl48.DEFAULT_ADMIN_ROLE(), actors.signer));
        assertFalse(tl72.hasRole(tl72.DEFAULT_ADMIN_ROLE(), actors.signer));
        assertFalse(tl72.hasRole(tl72.PROPOSER_ROLE(), actors.signer));
        assertFalse(tl72.hasRole(tl72.EXECUTOR_ROLE(), actors.signer));
        assertTrue(tl72.hasRole(tl72.PROPOSER_ROLE(), actors.proposer));
        assertTrue(tl72.hasRole(tl72.EXECUTOR_ROLE(), actors.executor));
        assertTrue(tl48.hasRole(tl48.PROPOSER_ROLE(), actors.proposer));
        assertTrue(tl48.hasRole(tl48.EXECUTOR_ROLE(), actors.executor));
        assertTrue(tl72.hasRole(tl72.CANCELLER_ROLE(), system.guardianModule));
        assertFalse(tl72.hasRole(tl72.EXECUTOR_ROLE(), address(0)));

        string memory candidate = vm.readFile(script.CANDIDATE_PATH());
        assertEq(candidate.readAddress(".vault"), system.vault);
        assertEq(candidate.readAddress(".keeper"), script.keeper());
        assertEq(candidate.readAddress(".keeperAdapter"), script.adapter());
        assertEq(candidate.readAddress(".rebalancerAdapter"), script.rebalancerAdapter());
        assertEq(candidate.readAddress(".owner"), ownerSafe);
        assertEq(candidate.readBool(".broadcast"), false);
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore);
        assertEq(vm.readFile("./deployments/base-sepolia.next.json"), nextBefore);
        assertEq(vm.readFile("./deployments/base-sepolia.v2.json"), v2Before);

        vm.removeFile(script.CANDIDATE_PATH());
    }

    function test_fork_assertFinalStateRevertsIfSignerOrDeployerKeepsARole() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), PRE_SHUTDOWN_FORK_BLOCK);
        address ownerSafe = _deploySafe();
        RedeployV2Fresh script = new RedeployV2Fresh();
        RedeployV2Fresh.Actors memory actors = _actors(ownerSafe);
        script.dryRunFor(actors, false);
        script.assertFinalState();

        TestnetDeployment memory system = script.deployment();
        TestnetVault vault = TestnetVault(system.vault);

        vm.prank(system.roleManager);
        vault.set_role(actors.signer, 1);
        vm.expectRevert(RedeployV2Fresh.DeployerKeptRole.selector);
        script.assertFinalState();

        vm.prank(system.roleManager);
        vault.set_role(actors.signer, 0);
        vm.prank(system.roleManager);
        vault.set_role(system.deployer, 1);
        vm.expectRevert(RedeployV2Fresh.DeployerKeptRole.selector);
        script.assertFinalState();

        vm.prank(system.roleManager);
        vault.set_role(system.deployer, 0);
        script.assertFinalState();

        TimelockController tl = TimelockController(payable(system.timelock72));
        bytes32 proposerRole = tl.PROPOSER_ROLE();
        vm.prank(system.timelock72);
        tl.grantRole(proposerRole, actors.signer);
        vm.expectRevert(RedeployV2Fresh.DeployerKeptRole.selector);
        script.assertFinalState();
    }

    function _actors(address ownerSafe) internal returns (RedeployV2Fresh.Actors memory actors) {
        actors.ownerSafe = ownerSafe;
        actors.guardian = makeAddr("fresh-fork-guardian");
        actors.allocator = makeAddr("fresh-fork-allocator");
        actors.proposer = makeAddr("fresh-fork-proposer");
        actors.executor = makeAddr("fresh-fork-executor");
        actors.signer = makeAddr("fresh-fork-signer");
        actors.workflowId = keccak256("veriyield.sepolia.v2.keeper.fork-dry-run");
        actors.workflowName = "veriyield-sepolia-v2-keeper";
        actors.workflowOwner = makeAddr("fresh-fork-workflow-owner");
        actors.rebalancerWorkflowId = keccak256("veriyield.sepolia.v2.rebalancer.fork-dry-run");
        actors.rebalancerWorkflowName = "veriyield-sepolia-v2-rebalancer";
        actors.rebalancerWorkflowOwner = makeAddr("fresh-fork-rebalancer-workflow-owner");
    }

    function _deploySafe() internal returns (address ownerSafe) {
        address ownerA = makeAddr("fresh-safe-owner-a");
        address ownerB = makeAddr("fresh-safe-owner-b");
        if (ownerA > ownerB) (ownerA, ownerB) = (ownerB, ownerA);
        address[] memory owners = new address[](2);
        owners[0] = ownerA;
        owners[1] = ownerB;
        bytes memory init = abi.encodeCall(
            ISafeSetupFresh.setup,
            (owners, 2, address(0), bytes(""), SAFE_FALLBACK, address(0), uint256(0), payable(address(0)))
        );
        ownerSafe = ISafeProxyFactoryFresh(SAFE_FACTORY)
            .createProxyWithNonce(SAFE_SINGLETON, init, uint256(keccak256("veriyield.fresh.v2.redeploy.safe")));
        assertEq(ISafeSetupFresh(ownerSafe).getThreshold(), 2);
        assertGt(ownerSafe.code.length, 0);
    }
}
