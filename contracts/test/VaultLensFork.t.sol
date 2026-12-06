// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {PpsCheckpoint} from "../src/lens/PpsCheckpoint.sol";
import {VaultLens} from "../src/lens/VaultLens.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetMigrator} from "../src/testnet/TestnetMigrator.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {VerifyLiveSepolia} from "../script/VerifyLiveSepolia.s.sol";

// Same pinned Base Sepolia block as LiveSepoliaForkTest. The USDC/USD round
// was inside the 25h limit, so deposits were open.
uint256 constant LIVE_FORK_BLOCK = 66_747_767;

/// @notice Lens reads against the live v1 vault and Chainlink feed. No broadcast.
contract VaultLensForkTest is Test {
    address internal constant LIVE_VAULT = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;
    address internal constant LIVE_FEED = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;

    VerifyLiveSepolia.Manifest internal live;
    PpsCheckpoint internal points;
    VaultLens internal lens;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, LIVE_FORK_BLOCK);
        assertEq(block.number, LIVE_FORK_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        VerifyLiveSepolia script = new VerifyLiveSepolia();
        script.check();
        live = script.manifest();
        assertEq(live.vault, LIVE_VAULT);
        assertEq(live.usdcUsdFeed, LIVE_FEED);
        points = new PpsCheckpoint();
        lens = new VaultLens(address(points));
    }

    function test_liveSnapshotIsSane() public view {
        TestnetVault vault = TestnetVault(live.vault);
        VaultLens.Snapshot memory s = lens.snapshot(live.vault);

        console2.log("block", block.number);
        console2.log("totalAssets", s.totalAssets);
        console2.log("totalSupply", s.totalSupply);
        console2.log("pricePerShare", s.pricePerShare);
        console2.log("idle", s.idle);
        console2.log("deployed", s.deployed);
        console2.log("maxDeposit", s.maxDeposit);
        console2.log("depositLimit", s.depositLimit);
        console2.log("launchRemaining", s.launchRemaining);
        console2.log("feedAnswer", uint256(s.feed.answer));
        console2.log("feedAge", s.feed.age);
        console2.log("feedUpdatedAt", s.feed.updatedAt);
        console2.log("depositReason", s.depositReason);
        console2.log("guardMoved", s.guard.effectiveMoved);
        console2.log("cooldownRemaining", s.guard.cooldownRemaining);
        console2.log("strategyDebt", s.strategies[0].currentDebt);

        assertTrue(s.vaultOk);
        assertEq(s.decimals, 6);
        assertGt(s.totalAssets, 0);
        assertGt(s.totalSupply, 0);
        assertGt(s.pricePerShare, 0.5e6);
        assertLt(s.pricePerShare, 1.5e6);
        assertTrue(s.balancesKnown);
        assertTrue(s.balancesMatch);
        assertEq(s.idle + s.deployed, s.totalAssets);
        assertEq(s.launchCap, 50_000e6);
        assertLt(s.totalAssets, s.launchCap);
        assertEq(s.launchRemaining, 50_000e6 - s.totalAssets);
        assertFalse(s.shutdown);
        assertTrue(s.shutdownKnown);
        assertEq(s.hook, live.hook);
        assertTrue(s.hookOk);
        assertTrue(s.sequencerOk);
        assertEq(s.feed.feed, LIVE_FEED);
        assertTrue(s.feed.ok);
        assertEq(s.feed.decimals, 8);
        assertGt(s.feed.answer, int256(0.9e8));
        assertLt(s.feed.answer, int256(1.1e8));
        assertEq(s.feed.staleLimit, BaseConstants.STALENESS);
        assertEq(s.feed.age, block.timestamp - s.feed.updatedAt);
        assertLt(s.feed.age, BaseConstants.STALENESS);
        assertFalse(s.feed.isStale);
        assertTrue(s.depositAvailable);
        assertEq(s.depositReason, lens.REASON_OK());
        assertGt(s.maxDeposit, 0);
        assertTrue(s.strategiesKnown);
        assertEq(s.strategies.length, 1);
        assertTrue(s.strategies[0].ok);
        assertEq(s.strategies[0].strategy, live.strategy);
        assertLe(s.strategies[0].currentDebt, s.totalAssets);
        assertTrue(s.guard.ok);
        assertEq(s.guard.guard, live.allocatorGuard);
        assertEq(s.guard.epochMoveBps, 2_500);
        assertEq(s.guard.cooldown, 1 hours);
        assertEq(s.guard.minIdleBps, 2_000);
        assertTrue(s.guard.limitsKnown);
        assertTrue(s.reporterOk);
        assertEq(s.reporter, live.reporter);
        assertFalse(s.unlockKnown);
        assertEq(vault.totalAssets(), s.totalAssets);
        assertEq(vault.pricePerShare(), s.pricePerShare);

        VaultLens.ApyView memory a = lens.apy(live.vault);
        assertFalse(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.points, 0);
        assertEq(a.method, lens.APY_NONE());
    }

    function test_liveStaleFeedMatchesTheHook() public {
        VaultLens.Snapshot memory open = lens.snapshot(live.vault);
        assertEq(open.depositReason, lens.REASON_OK());
        uint256 updatedAt = open.feed.updatedAt;
        vm.warp(updatedAt + BaseConstants.STALENESS);
        VaultLens.Snapshot memory boundary = lens.snapshot(live.vault);
        assertFalse(boundary.feed.isStale);
        assertEq(boundary.depositReason, lens.REASON_OK());
        assertGt(TestnetVault(live.vault).maxDeposit(address(0)), 0);

        vm.warp(updatedAt + BaseConstants.STALENESS + 1);
        VaultLens.Snapshot memory stale = lens.snapshot(live.vault);
        assertTrue(stale.feed.isStale);
        assertEq(stale.feed.age, BaseConstants.STALENESS + 1);
        assertEq(stale.depositReason, lens.REASON_STALE());
        assertFalse(stale.depositAvailable);
        assertEq(stale.maxDeposit, 0);
        assertEq(TestnetVault(live.vault).maxDeposit(address(0)), 0);
        assertGt(stale.totalAssets, 0);
    }

    function test_livePauseLeavesRedeemOpen() public {
        TestnetVault vault = TestnetVault(live.vault);
        vm.prank(live.guardian);
        GuardianPause(live.guardianModule).pauseDeposits();
        VaultLens.Snapshot memory pausedShot = lens.snapshot(live.vault);
        assertEq(pausedShot.depositReason, lens.REASON_PAUSED());
        assertFalse(pausedShot.depositAvailable);
        assertEq(pausedShot.maxDeposit, 0);
        VaultLens.UserView memory holder = lens.userView(live.vault, BaseConstants.BURN, address(0));
        assertGt(holder.shares, 0);
        assertEq(holder.maxRedeem, vault.maxRedeem(BaseConstants.BURN));
        assertGt(holder.maxWithdraw, 0);
    }

    function test_liveCapReached() public {
        TestnetVault vault = TestnetVault(live.vault);
        uint256 assets = vault.totalAssets();
        vm.prank(live.guardian);
        GuardianPause(live.guardianModule).lowerCap(assets);
        VaultLens.Snapshot memory s = lens.snapshot(live.vault);
        assertEq(s.depositLimit, assets);
        assertEq(s.depositLimitRemaining, 0);
        assertEq(s.maxDeposit, 0);
        assertEq(s.depositReason, lens.REASON_CAP());
        assertFalse(s.depositAvailable);
        assertGt(s.launchRemaining, 0);
        assertEq(vault.maxDeposit(address(0)), 0);
    }

    function test_liveShutdownWinsOverStale() public {
        vm.prank(live.guardian);
        GuardianPause(live.guardianModule).shutdownVault();
        (, , , uint256 updatedAt,) = Feed(live.usdcUsdFeed).latestRoundData();
        vm.warp(updatedAt + BaseConstants.STALENESS + 1);
        VaultLens.Snapshot memory s = lens.snapshot(live.vault);
        assertTrue(s.shutdown);
        assertTrue(s.feed.isStale);
        assertEq(s.depositReason, lens.REASON_SHUTDOWN());
        assertFalse(s.depositAvailable);
    }

    function test_liveUserAndFlatApy() public {
        TestnetVault vault = TestnetVault(live.vault);
        address burn = BaseConstants.BURN;
        VaultLens.UserView memory holder = lens.userView(live.vault, burn, address(0));
        assertTrue(holder.positionOk);
        assertFalse(holder.migrationRequested);
        assertEq(holder.shares, vault.balanceOf(burn));
        assertEq(holder.assets, vault.convertToAssets(holder.shares));
        assertEq(holder.maxRedeem, vault.maxRedeem(burn));
        assertEq(holder.maxWithdraw, vault.maxWithdraw(burn));
        assertGt(holder.shares, 0);

        TestnetVault v2 = new TestnetVault(live.usdc, address(this), vault.factory());
        TestnetMigrator migrator = new TestnetMigrator(live.vault, address(v2));
        VaultLens.UserView memory preview = lens.userView(live.vault, burn, address(migrator));
        (uint256 shares, uint256 assets, uint256 room) = migrator.quote(burn, type(uint256).max);
        assertTrue(preview.migrationMatches);
        assertTrue(preview.migrationPossible);
        assertEq(preview.migrateShares, shares);
        assertEq(preview.migrateAssets, assets);
        assertEq(preview.migrateRoom, room);

        uint256 pps = vault.pricePerShare();
        assertTrue(points.record(live.vault));
        assertFalse(lens.apy(live.vault).sufficient);
        vm.warp(block.timestamp + 12 hours);
        assertEq(vault.pricePerShare(), pps);
        assertTrue(points.record(live.vault));
        VaultLens.ApyView memory a = lens.apy(live.vault);
        assertTrue(a.sufficient);
        assertEq(a.apyWad, 0);
        assertEq(a.method, lens.APY_CHECKPOINT());
        assertEq(a.points, 2);
        assertEq(a.ppsThen, pps);
        assertEq(a.ppsNow, pps);
        assertEq(a.elapsed, 12 hours);
        console2.log("flatApyWad", uint256(a.apyWad));
        console2.log("flatPoints", a.points);
        console2.log("flatElapsed", a.elapsed);
    }
}

interface GuardianPause {
    function pauseDeposits() external;
    function lowerCap(uint256 newCap) external;
    function shutdownVault() external;
}

interface Feed {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}
