// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {PrepareTwoKeyShutdown} from "../script/PrepareTwoKeyShutdown.s.sol";
import {PRE_SHUTDOWN_FORK_BLOCK} from "./PreShutdownFork.sol";

/// @notice Gates and the already-enabled return. No RPC.
contract PrepareTwoKeyShutdownGuardTest is Test {
    PrepareTwoKeyShutdown internal script;

    function setUp() public {
        script = new PrepareTwoKeyShutdown();
    }

    function test_liveCalldataMatchesCast() public view {
        (address from, address to, bytes memory data) = script.liveTx();
        assertEq(from, script.OWNER());
        assertEq(to, script.MODULE());
        assertEq(data, hex"c7f1233c");
        assertEq(script.enableCalldata(), hex"c7f1233c");
        assertTrue(from != script.HOLDER());
        assertTrue(to != script.V1_MODULE());
    }

    function test_refusesTheV1Module() public {
        assertEq(script.V1_MODULE(), 0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C);
        assertEq(script.HOLDER(), 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5);
        address module = script.MODULE();
        address v1 = script.V1_MODULE();
        assertTrue(module != v1);
        assertTrue(script.OWNER() != script.HOLDER());
        script.revertIfV1(module);
        vm.expectRevert(PrepareTwoKeyShutdown.V1TargetRefused.selector);
        script.revertIfV1(v1);
    }

    function test_broadcastRefusesWithoutSending() public {
        vm.expectRevert(PrepareTwoKeyShutdown.BroadcastRefused.selector);
        script.runAs(true);
    }

    function test_mainnetIsBlockedBeforeAnyFork() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(PrepareTwoKeyShutdown.MainnetBlocked.selector);
        script.run();
    }

    function test_revertsWhenTheModuleHasNoCode() public {
        vm.chainId(TestnetConstants.CHAIN_ID);
        vm.expectRevert(abi.encodeWithSelector(PrepareTwoKeyShutdown.NoCode.selector, 0));
        script.run();
    }

    function test_alreadyEnabledDoesNotCallEnable() public {
        vm.chainId(TestnetConstants.CHAIN_ID);
        _etchIdentity();
        _mockIdentity(true);

        vm.expectCall(script.MODULE(), abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ()), 0);
        bool enabledNow = script.run();
        assertFalse(enabledNow);
        assertTrue(script.alreadyEnabled());
        assertFalse(script.didEnable());
        assertEq(script.enabledAt(), 1_700_000_000);
        assertFalse(script.raiseCapExecuted());
        assertFalse(script.shutdownConfirmedOnFork());
    }

    function _etchIdentity() internal {
        vm.etch(script.MODULE(), new bytes(script.MODULE_CODE_SIZE()));
        vm.etch(script.VAULT(), hex"00");
        vm.etch(script.HOOK(), hex"00");
        vm.etch(script.GUARD(), hex"00");
        vm.etch(script.TL48(), hex"00");
        vm.etch(script.TL72(), hex"00");
    }

    function _mockIdentity(bool twoKey) internal {
        address module = script.MODULE();
        _mock(module, "OWNER_SAFE()", abi.encode(script.OWNER()));
        _mock(module, "guardian()", abi.encode(script.GUARDIAN()));
        _mock(module, "VAULT()", abi.encode(script.VAULT()));
        _mock(module, "TIMELOCK_48()", abi.encode(script.TL48()));
        _mock(module, "TIMELOCK_72()", abi.encode(script.TL72()));
        _mock(module, "hook()", abi.encode(script.HOOK()));
        _mock(module, "DEPLOYER()", abi.encode(script.HOLDER()));
        _mock(module, "testnetMode()", abi.encode(true));
        _mock(module, "enforceSafeThreshold()", abi.encode(false));
        _mock(module, "closed()", abi.encode(true));
        _mock(module, "requiresLooseningConfirm()", abi.encode(false));
        _mock(module, "twoKeyShutdown()", abi.encode(twoKey));
        _mock(module, "twoKeyEnabledAt()", abi.encode(uint256(1_700_000_000)));

        _mock(script.HOOK(), "VAULT()", abi.encode(script.VAULT()));
        _mock(script.HOOK(), "TIMELOCK()", abi.encode(script.TL48()));
        _mock(script.HOOK(), "GUARDIAN_MODULE()", abi.encode(module));
        _mock(script.GUARD(), "VAULT()", abi.encode(script.VAULT()));
        _mock(script.GUARD(), "TIMELOCK()", abi.encode(script.TL72()));
        _mock(script.GUARD(), "GUARDIAN_MODULE()", abi.encode(module));
    }

    function _mock(address target, string memory sig, bytes memory ret) internal {
        vm.mockCall(target, abi.encodeWithSignature(sig), ret);
    }
}

/// @notice Full dry-run against current Base Sepolia. No broadcast.
contract PrepareTwoKeyShutdownForkTest is Test {
    function test_forkDryRunEnablesTwoKeyAndShowsTheFollowUps() public {
        _fork();
        PrepareTwoKeyShutdown script = new PrepareTwoKeyShutdown();
        assertTrue(script.run());
        assertTrue(script.didEnable());
        assertFalse(script.alreadyEnabled());

        GuardianModule module = GuardianModule(script.MODULE());
        TestnetVault vault = TestnetVault(script.VAULT());
        assertTrue(module.twoKeyShutdown());
        assertEq(module.twoKeyEnabledAt(), script.enabledAt());
        assertGt(script.enabledAt(), 0);
        assertTrue(script.postflightVaultOpen());
        assertTrue(script.guardianAloneReverted());
        assertTrue(script.depositsUnchanged());
        assertTrue(script.withdrawsUnchanged());
        assertGt(script.postflightMaxDeposit(), 0);
        assertTrue(script.looseningBlockedBefore());
        assertTrue(script.raiseCapExecuted());
        assertTrue(script.setParamsExecuted());
        assertEq(OracleDepositHook(script.HOOK()).cap(), script.capBefore() + script.CAP_RAISE());
        assertEq(AllocatorGuard(script.GUARD()).minIdleBps(), script.minIdleBefore() - 1);
        assertTrue(script.expiredProposalReverted());
        assertTrue(script.shutdownConfirmedOnFork());
        assertTrue(vault.isShutdown());
        assertEq(script.holderWithdrawn(), script.ROUND_TRIP());
        assertEq(vault.balanceOf(script.HOLDER()), script.HOLDER_SHARES() - script.ROUND_TRIP());
        assertEq(vault.maxDeposit(script.HOLDER()), 0);
        assertFalse(GuardianModule(script.V1_MODULE()).twoKeyShutdown());

        uint256 cap = OracleDepositHook(script.HOOK()).cap();
        uint256 idleBps = AllocatorGuard(script.GUARD()).minIdleBps();
        PrepareTwoKeyShutdown again = new PrepareTwoKeyShutdown();
        assertFalse(again.run());
        assertTrue(again.alreadyEnabled());
        assertFalse(again.didEnable());
        assertEq(OracleDepositHook(script.HOOK()).cap(), cap);
        assertEq(AllocatorGuard(script.GUARD()).minIdleBps(), idleBps);
        assertTrue(vault.isShutdown());
    }

    function test_forkAlreadyEnabledSkipsEnableAndLoosening() public {
        _fork();
        PrepareTwoKeyShutdown script = new PrepareTwoKeyShutdown();
        address module = script.MODULE();
        address hook = script.HOOK();
        address guard = script.GUARD();
        address owner = script.OWNER();
        uint256 cap = OracleDepositHook(hook).cap();
        uint256 idleBps = AllocatorGuard(guard).minIdleBps();
        vm.prank(owner);
        GuardianModule(module).enableTwoKeyShutdown();

        assertFalse(script.run());
        assertTrue(script.alreadyEnabled());
        assertFalse(script.didEnable());
        assertTrue(GuardianModule(script.MODULE()).twoKeyShutdown());
        assertGt(script.enabledAt(), 0);
        assertEq(OracleDepositHook(hook).cap(), cap);
        assertEq(AllocatorGuard(guard).minIdleBps(), idleBps);
        assertFalse(TestnetVault(script.VAULT()).isShutdown());
        assertEq(TestnetVault(script.VAULT()).balanceOf(script.HOLDER()), script.HOLDER_SHARES());
    }

    function test_forkRefusesAnOpenProposal() public {
        _fork();
        PrepareTwoKeyShutdown script = new PrepareTwoKeyShutdown();
        address module = script.MODULE();
        address guardian = script.GUARDIAN();
        vm.prank(guardian);
        GuardianModule(module).proposeShutdown();
        uint256 expiry = GuardianModule(module).shutdownProposalExpiry();
        vm.expectRevert(abi.encodeWithSelector(PrepareTwoKeyShutdown.OpenProposal.selector, expiry));
        script.run();
        assertFalse(GuardianModule(module).twoKeyShutdown());
    }

    function test_forkRefusesWhenTheVaultIsShut() public {
        _fork();
        PrepareTwoKeyShutdown script = new PrepareTwoKeyShutdown();
        address module = script.MODULE();
        address guardian = script.GUARDIAN();
        vm.prank(guardian);
        GuardianModule(module).shutdownVault();
        vm.expectRevert(PrepareTwoKeyShutdown.VaultAlreadyShut.selector);
        script.run();
        assertFalse(GuardianModule(module).twoKeyShutdown());
        assertTrue(TestnetVault(script.VAULT()).isShutdown());
    }

    function _fork() internal {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, PRE_SHUTDOWN_FORK_BLOCK);
    }
}
