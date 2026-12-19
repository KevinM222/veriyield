// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {RotateV2Signers} from "../script/RotateV2Signers.s.sol";
import {PRE_SHUTDOWN_FORK_BLOCK} from "./PreShutdownFork.sol";

/// @notice Signer-list gates. No RPC.
contract RotateV2SignersGuardTest is Test {
    RotateV2Signers internal script;

    function setUp() public {
        script = new RotateV2Signers();
    }

    function test_broadcastRefuses() public {
        vm.expectRevert(RotateV2Signers.BroadcastRefused.selector);
        script.runAs(true);
    }

    function test_mainnetIsBlockedBeforeAnyFork() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(RotateV2Signers.MainnetBlocked.selector);
        script.run();
    }

    function test_rejectsEmptyProposers() public {
        address[] memory empty = new address[](0);
        address[] memory one = new address[](1);
        one[0] = address(0xA11CE);
        vm.expectRevert(RotateV2Signers.EmptySigners.selector);
        script.resolveSigners(empty, one, one, true, true);

        vm.expectRevert(RotateV2Signers.EmptySigners.selector);
        script.resolveSigners(one, empty, one, true, true);

        vm.expectRevert(RotateV2Signers.EmptySigners.selector);
        script.resolveSigners(one, one, empty, true, true);
    }

    function test_rejectsTempSigners() public {
        address[] memory bad = new address[](1);
        bad[0] = script.SEC();
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.TempSigner.selector, script.SEC()));
        script.resolveSigners(bad, bad, bad, true, true);

        bad[0] = script.CL();
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.TempSigner.selector, script.CL()));
        script.resolveSigners(bad, bad, bad, true, true);

        address[] memory ok = new address[](1);
        ok[0] = address(0xA11CE);
        bad[0] = script.SEC();
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.TempSigner.selector, script.SEC()));
        script.resolveSigners(ok, bad, ok, true, true);

        bad[0] = script.CL();
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.TempSigner.selector, script.CL()));
        script.resolveSigners(ok, ok, bad, true, true);
    }

    function test_rejectsDeployer() public {
        address[] memory bad = new address[](1);
        bad[0] = script.DEPLOYER();
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.DeployerSigner.selector, script.DEPLOYER()));
        script.resolveSigners(bad, bad, bad, true, true);

        address[] memory ok = new address[](1);
        ok[0] = address(0xA11CE);
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.DeployerSigner.selector, script.DEPLOYER()));
        script.resolveSigners(ok, bad, ok, true, true);
    }

    function test_rejectsZeroAndDuplicates() public {
        address[] memory bad = new address[](1);
        bad[0] = address(0);
        vm.expectRevert(RotateV2Signers.ZeroSigner.selector);
        script.resolveSigners(bad, bad, bad, true, true);

        address[] memory dup = new address[](2);
        dup[0] = address(0xA11CE);
        dup[1] = address(0xA11CE);
        vm.expectRevert(abi.encodeWithSelector(RotateV2Signers.DuplicateSigner.selector, address(0xA11CE)));
        script.resolveSigners(dup, dup, dup, true, true);
    }

    function test_executorsAndCancellersDefaultToProposers() public view {
        address[] memory two = new address[](2);
        two[0] = address(0xA11CE);
        two[1] = address(0xB0B);
        address[] memory ignored = new address[](1);
        ignored[0] = address(0xCAFE);
        (address[] memory p, address[] memory e, address[] memory c) =
            script.resolveSigners(two, ignored, ignored, false, false);
        assertEq(p.length, 2);
        assertEq(e.length, 2);
        assertEq(c.length, 2);
        assertEq(e[0], two[0]);
        assertEq(e[1], two[1]);
        assertEq(c[0], two[0]);
        assertEq(c[1], two[1]);
    }
}

/// @notice Full rotation against current Base Sepolia. No broadcast.
/// The role-log walk is capped at the creation block. Every RoleGranted and
/// RoleRevoked for these timelocks was in that block when this was written.
/// `dry-run-rotate-signers.sh` walks through the fork head.
contract RotateV2SignersForkTest is Test {
    address internal constant PLACEHOLDER_A = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    address internal constant PLACEHOLDER_B = 0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249;
    address internal constant PLACEHOLDER_GUARDIAN = 0xBfF6a0Aba2a3a09e3B20211D8F11f55c7D4b7FdD;
    address internal constant PLACEHOLDER_ALLOCATOR = 0x6cD52D32Cb7102D8bed2303e11b8f12e8B5D7BFe;

    function test_forkRotatesSignersAndGuardianShutdownStillWorks() public {
        // The script forks the live tip only when the chain id is not Base Sepolia.
        // Fork the pre-shutdown block first so that script keeps this state.
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), PRE_SHUTDOWN_FORK_BLOCK);
        vm.setEnv(
            "NEW_PROPOSERS",
            string.concat(vm.toString(PLACEHOLDER_A), ",", vm.toString(PLACEHOLDER_B))
        );
        vm.setEnv("NEW_GUARDIAN", vm.toString(PLACEHOLDER_GUARDIAN));
        vm.setEnv("NEW_ALLOCATOR", vm.toString(PLACEHOLDER_ALLOCATOR));
        vm.setEnv("VERIYIELD_ROLE_LOG_HEAD", "68038503");

        RotateV2Signers script = new RotateV2Signers();
        script.run();

        assertEq(script.proposerCount(), 2);
        assertEq(script.proposers(0), PLACEHOLDER_A);
        assertEq(script.proposers(1), PLACEHOLDER_B);
        assertTrue(script.rotateGuardian());
        assertTrue(script.rotateAllocator());
        assertEq(script.newGuardian(), PLACEHOLDER_GUARDIAN);
        assertEq(script.newAllocator(), PLACEHOLDER_ALLOCATOR);
        assertEq(script.delayBefore(), TestnetConstants.DELAY);
        assertEq(script.roleLogHead(), script.ROLE_LOG_START());
        assertEq(script.roleLogEvents(), 20);

        _assertTimelock(script, script.TL48());
        _assertTimelock(script, script.TL72());

        GuardianModule module = GuardianModule(script.MODULE());
        assertEq(module.OWNER_SAFE(), script.SEC());
        assertEq(module.guardian(), PLACEHOLDER_GUARDIAN);
        assertFalse(module.twoKeyShutdown());
        assertEq(VeriYieldRoleManager(script.ROLE_MANAGER()).OWNER(), script.TL72());
        assertFalse(AllocatorGuard(script.GUARD()).allocators(script.ALLOCATOR()));
        assertTrue(AllocatorGuard(script.GUARD()).allocators(PLACEHOLDER_ALLOCATOR));
        assertFalse(TestnetVault(script.VAULT()).isShutdown());

        bytes4 scheduleSel = TimelockController.scheduleBatch.selector;
        bytes4 executeSel = TimelockController.executeBatch.selector;
        assertEq(_selector(script.tl48Schedule()), scheduleSel);
        assertEq(_selector(script.tl72Schedule()), scheduleSel);
        assertEq(_selector(script.tl48Execute()), executeSel);
        assertEq(_selector(script.tl72Execute()), executeSel);

        _tempCannotSchedule(script.TL48(), script.SEC());
        _tempCannotSchedule(script.TL72(), script.CL());
        _newSignerHarmless(script.TL48(), PLACEHOLDER_A);
        _newSignerHarmless(script.TL72(), PLACEHOLDER_B);

        assertEq(TimelockController(payable(script.TL48())).getMinDelay(), TestnetConstants.DELAY);
        assertEq(TimelockController(payable(script.TL72())).getMinDelay(), TestnetConstants.DELAY);
        assertFalse(module.twoKeyShutdown());
        assertFalse(TestnetVault(script.VAULT()).isShutdown());

        vm.prank(PLACEHOLDER_GUARDIAN);
        module.shutdownVault();
        assertTrue(TestnetVault(script.VAULT()).isShutdown());
        assertGt(module.shutdownAt(), 0);
        assertEq(module.OWNER_SAFE(), script.SEC());
    }

    function _selector(bytes memory data) internal pure returns (bytes4 sel) {
        assembly {
            sel := mload(add(data, 32))
        }
    }

    function _assertTimelock(RotateV2Signers script, address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), PLACEHOLDER_A));
        assertTrue(tl.hasRole(tl.EXECUTOR_ROLE(), PLACEHOLDER_A));
        assertTrue(tl.hasRole(tl.CANCELLER_ROLE(), PLACEHOLDER_A));
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), PLACEHOLDER_B));
        assertTrue(tl.hasRole(tl.EXECUTOR_ROLE(), PLACEHOLDER_B));
        assertTrue(tl.hasRole(tl.CANCELLER_ROLE(), PLACEHOLDER_B));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), script.SEC()));
        assertFalse(tl.hasRole(tl.EXECUTOR_ROLE(), script.SEC()));
        assertFalse(tl.hasRole(tl.CANCELLER_ROLE(), script.SEC()));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), script.CL()));
        assertFalse(tl.hasRole(tl.EXECUTOR_ROLE(), script.CL()));
        assertFalse(tl.hasRole(tl.CANCELLER_ROLE(), script.CL()));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), script.DEPLOYER()));
        assertFalse(tl.hasRole(tl.EXECUTOR_ROLE(), script.DEPLOYER()));
        assertFalse(tl.hasRole(tl.CANCELLER_ROLE(), script.DEPLOYER()));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), script.DEPLOYER()));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), script.SEC()));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), script.CL()));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), PLACEHOLDER_A));
        assertTrue(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), timelock));
        assertTrue(tl.hasRole(tl.CANCELLER_ROLE(), script.MODULE()));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), script.MODULE()));
        assertFalse(tl.hasRole(tl.EXECUTOR_ROLE(), address(0)));
        assertEq(tl.getMinDelay(), TestnetConstants.DELAY);
    }

    function _tempCannotSchedule(address timelock, address temp) internal {
        TimelockController tl = TimelockController(payable(timelock));
        bytes memory data = abi.encodeWithSignature("getMinDelay()");
        uint256 delay = tl.getMinDelay();
        bytes32 salt = keccak256(abi.encodePacked("temp", temp, timelock));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), temp));
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, temp, tl.PROPOSER_ROLE())
        );
        vm.prank(temp);
        tl.schedule(timelock, 0, data, bytes32(0), salt, delay);
    }

    function _newSignerHarmless(address timelock, address signer) internal {
        TimelockController tl = TimelockController(payable(timelock));
        bytes memory data = abi.encodeWithSignature("getMinDelay()");
        bytes32 salt = keccak256(abi.encodePacked("veriyield.rotate.harmless", timelock));
        uint256 delay = tl.getMinDelay();
        uint256 before = delay;
        vm.prank(signer);
        tl.schedule(timelock, 0, data, bytes32(0), salt, delay);
        uint256 readyAt = tl.getTimestamp(tl.hashOperation(timelock, 0, data, bytes32(0), salt));
        if (block.timestamp < readyAt) vm.warp(readyAt);
        vm.prank(signer);
        tl.execute(timelock, 0, data, bytes32(0), salt);
        assertEq(tl.getMinDelay(), before);
        assertTrue(tl.isOperationDone(tl.hashOperation(timelock, 0, data, bytes32(0), salt)));
    }
}
