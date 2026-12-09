// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {PrepareV2Keeper} from "../script/PrepareV2Keeper.s.sol";

/// @notice Binding and broadcast gates. No RPC.
contract PrepareV2KeeperGuardTest is Test {
    function test_broadcastRefusesUnlessTheFlagIsSet() public {
        PrepareV2Keeper script = new PrepareV2Keeper();
        assertFalse(script.broadcastAllowed());
        vm.expectRevert(PrepareV2Keeper.BroadcastRefused.selector);
        script.runAs(true);

        vm.setEnv("VERIYIELD_ENABLE_V2_KEEPER", "true");
        assertTrue(script.broadcastAllowed());
        vm.setEnv("VERIYIELD_V2_KEEPER_PHASE", "all");
        vm.expectRevert(PrepareV2Keeper.SplitBroadcast.selector);
        script.runAs(true);

        vm.setEnv("VERIYIELD_ENABLE_V2_KEEPER", "false");
        vm.setEnv("VERIYIELD_V2_KEEPER_PHASE", "all");
        assertFalse(script.broadcastAllowed());
        vm.expectRevert(PrepareV2Keeper.BroadcastRefused.selector);
        script.runAs(true);
    }

    function test_mainnetIsBlockedBeforeAnyFork() public {
        PrepareV2Keeper script = new PrepareV2Keeper();
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(PrepareV2Keeper.MainnetBlocked.selector);
        script.run();
    }

    function test_rejectsAKeeperBoundToV1() public {
        PrepareV2Keeper script = new PrepareV2Keeper();
        address v1Keeper = script.V1_KEEPER();
        vm.expectRevert(abi.encodeWithSelector(PrepareV2Keeper.KeeperBoundToV1.selector, v1Keeper));
        script.requireV2Keeper(v1Keeper);

        TestnetKeeper v1 =
            new TestnetKeeper(script.V1_VAULT(), script.V1_STRATEGY(), script.V2_REPORTER(), script.V1_GUARD());
        vm.expectRevert(abi.encodeWithSelector(PrepareV2Keeper.KeeperBoundToV1.selector, address(v1)));
        script.requireV2Keeper(address(v1));

        TestnetKeeper v1Guard =
            new TestnetKeeper(script.V2_VAULT(), script.V2_STRATEGY(), script.V2_REPORTER(), script.V1_GUARD());
        vm.expectRevert(abi.encodeWithSelector(PrepareV2Keeper.KeeperBoundToV1.selector, address(v1Guard)));
        script.requireV2Keeper(address(v1Guard));

        TestnetKeeper v1Vault =
            new TestnetKeeper(script.V1_VAULT(), script.V2_STRATEGY(), script.V2_REPORTER(), script.V2_GUARD());
        vm.expectRevert(abi.encodeWithSelector(PrepareV2Keeper.KeeperBoundToV1.selector, address(v1Vault)));
        script.requireV2Keeper(address(v1Vault));
    }

    function test_acceptsAKeeperBoundToV2() public {
        PrepareV2Keeper script = new PrepareV2Keeper();
        TestnetKeeper keeper =
            new TestnetKeeper(script.V2_VAULT(), script.V2_STRATEGY(), script.V2_REPORTER(), script.V2_GUARD());
        script.requireV2Keeper(address(keeper));
        assertEq(address(keeper.vault()), script.V2_VAULT());
        assertEq(address(keeper.strategy()), script.V2_STRATEGY());
        assertEq(address(keeper.guard()), script.V2_GUARD());
        assertTrue(address(keeper) != script.V1_KEEPER());
    }

    function test_rejectsAKeeperBoundToNeitherVault() public {
        PrepareV2Keeper script = new PrepareV2Keeper();
        TestnetKeeper keeper = new TestnetKeeper(address(1), address(2), address(3), address(4));
        vm.expectRevert(abi.encodeWithSelector(PrepareV2Keeper.WrongBinding.selector, address(keeper)));
        script.requireV2Keeper(address(keeper));
    }

    function test_broadcastKeyIgnoresAGenericPrivateKey() public {
        vm.setEnv("PRIVATE_KEY", "0x2");
        PrepareV2Keeper script = new PrepareV2Keeper();
        vm.expectRevert(PrepareV2Keeper.TestnetKeyRequired.selector);
        script.requireBroadcastKey();

        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0x1");
        script.requireBroadcastKey();

        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0");
        vm.expectRevert(PrepareV2Keeper.TestnetKeyRequired.selector);
        script.requireBroadcastKey();
    }
}

/// @notice Full dry-run against current Base Sepolia. No broadcast.
contract PrepareV2KeeperForkTest is Test {
    function test_forkDryRunGrantsTheV2KeeperAndAllocatesIdle() public {
        vm.setEnv("VERIYIELD_ENABLE_V2_KEEPER", "false");
        vm.setEnv("VERIYIELD_V2_KEEPER_PHASE", "all");

        PrepareV2Keeper script = new PrepareV2Keeper();
        uint256 ppsBefore = 1e6;
        address keeper = script.run();

        assertTrue(AllocatorGuard(script.V2_GUARD()).allocators(keeper));
        assertFalse(AllocatorGuard(script.V2_GUARD()).allocators(script.V1_KEEPER()));
        assertTrue(AllocatorGuard(script.V1_GUARD()).allocators(script.V1_KEEPER()));

        TestnetKeeper bound = TestnetKeeper(payable(keeper));
        assertEq(address(bound.vault()), script.V2_VAULT());
        assertEq(address(bound.strategy()), script.V2_STRATEGY());
        assertEq(address(bound.guard()), script.V2_GUARD());
        script.requireV2Keeper(keeper);

        TestnetVault vault = TestnetVault(script.V2_VAULT());
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(script.V2_STRATEGY());
        assertGt(vault.totalDebt(), 0);
        assertGe(vault.totalAssets(), script.IDLE_USDC());
        assertGe(vault.pricePerShare(), ppsBefore);
        assertApproxEqAbs(strategy.totalAssets(), script.STRATEGY_AFTER_FLOOR(), script.OUTCOME_TOLERANCE());
        assertLe(vault.totalIdle(), (vault.totalAssets() * 2_000) / 10_000 + script.OUTCOME_TOLERANCE());
    }
}
