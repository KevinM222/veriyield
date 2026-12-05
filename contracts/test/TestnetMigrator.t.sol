// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment} from "../src/testnet/TestnetDeployer.sol";
import {TestnetMigrator} from "../src/testnet/TestnetMigrator.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {DeployTestnet} from "../script/DeployTestnet.s.sol";
import {MigrateV1ToV2} from "../script/MigrateV1ToV2.s.sol";

contract TestnetMigratorTest is Test {
    MockAsset internal usdc;
    MockVault internal v1;
    MockVault internal v2;
    TestnetMigrator internal migrator;
    address internal user;

    function setUp() public {
        usdc = new MockAsset();
        v1 = new MockVault(address(usdc));
        v2 = new MockVault(address(usdc));
        migrator = new TestnetMigrator(address(v1), address(v2));
        user = makeAddr("holder");
    }

    function test_migratesPartialThenTheRest() public {
        _fund(user, 1_000e6);
        _deposit(user, 1_000e6);

        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        (uint256 assets, uint256 out) = migrator.migrate(400e6, 1, 400e6);
        vm.stopPrank();

        assertEq(assets, 400e6);
        assertEq(out, 400e6);
        assertEq(v2.balanceOf(user), 400e6);
        assertEq(v1.balanceOf(user), 600e6);
        _assertEmpty();

        vm.prank(user);
        (assets, out) = migrator.migrate(type(uint256).max, 1, 600e6);
        assertEq(assets, 600e6);
        assertEq(out, 600e6);
        assertEq(v1.balanceOf(user), 0);
        assertEq(v2.balanceOf(user), 1_000e6);
        _assertEmpty();
    }

    function test_maxSharesOnAnEmptyBalanceReverts() public {
        vm.prank(user);
        vm.expectRevert(TestnetMigrator.ZeroShares.selector);
        migrator.migrate(type(uint256).max, 0, 1);
        assertEq(v1.redeemCalls(), 0);
    }

    function test_oneWeiShortfallIsDeposited() public {
        _fund(user, 1_000e6);
        _deposit(user, 1_000e6);
        v1.setShort(1);

        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        (uint256 assets, uint256 out) = migrator.migrate(type(uint256).max, 1, 1);
        vm.stopPrank();

        assertEq(assets, 1_000e6 - 1, "actual assets, not the preview");
        assertEq(out, 1_000e6 - 1);
        assertEq(v1.balanceOf(user), 0);
        assertEq(usdc.balanceOf(address(v1)), 1, "the wei stays in v1");
        _assertEmpty();
    }

    function test_zeroMaxLossRevertsOnAOneWeiShortfall() public {
        _fund(user, 1_000e6);
        _deposit(user, 1_000e6);
        v1.setShort(1);
        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        vm.expectRevert(bytes("TooMuchLoss"));
        migrator.migrate(type(uint256).max, 0, 1);
        vm.stopPrank();
        assertEq(v1.balanceOf(user), 1_000e6);
        _assertEmpty();
    }

    function test_shortRoomRevertsBeforeRedeem() public {
        _fund(user, 100e6);
        _deposit(user, 100e6);
        v2.setRoom(50e6);
        uint256 assetsBefore = usdc.balanceOf(address(v1));

        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.DepositUnavailable.selector, 100e6, 50e6));
        migrator.migrate(type(uint256).max, 10, 1);
        vm.stopPrank();

        assertEq(v1.redeemCalls(), 0);
        assertEq(v1.balanceOf(user), 100e6);
        assertEq(usdc.balanceOf(address(v1)), assetsBefore);
        _assertEmpty();
    }

    function test_slippageRevertsAndReturnsTheShares() public {
        _fund(user, 100e6);
        _deposit(user, 100e6);
        v2.setSharesBps(5_000);
        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.Slippage.selector, 50e6, 100e6));
        migrator.migrate(100e6, 10, 100e6);
        vm.stopPrank();
        assertEq(v1.balanceOf(user), 100e6);
        assertEq(v2.balanceOf(user), 0);
        _assertEmpty();
    }

    function test_revertsOnADifferentAssetOrSameVault() public {
        MockVault other = new MockVault(address(new MockAsset()));
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.AssetMismatch.selector, address(usdc), other.asset()));
        new TestnetMigrator(address(v1), address(other));
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.AssetMismatch.selector, other.asset(), address(usdc)));
        new TestnetMigrator(address(other), address(v2));
        vm.expectRevert(TestnetMigrator.BadVault.selector);
        new TestnetMigrator(address(v1), address(v1));
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.MaxLoss.selector, 101));
        vm.prank(user);
        migrator.migrate(1, 101, 1);
        assertEq(v1.redeemCalls(), 0);
    }

    function test_constructorRejectsZeroAddressesAndZeroAsset() public {
        vm.expectRevert(TestnetMigrator.BadVault.selector);
        new TestnetMigrator(address(0), address(v2));
        vm.expectRevert(TestnetMigrator.BadVault.selector);
        new TestnetMigrator(address(v1), address(0));
        vm.expectRevert(TestnetMigrator.BadVault.selector);
        new TestnetMigrator(address(0), address(0));

        MockVault zeroAsset = new MockVault(address(0));
        MockVault alsoZero = new MockVault(address(0));
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.AssetMismatch.selector, address(0), address(0)));
        new TestnetMigrator(address(zeroAsset), address(alsoZero));

        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.AssetMismatch.selector, address(0), address(usdc)));
        new TestnetMigrator(address(zeroAsset), address(v2));
    }

    function test_constructorPinsVaultsAndAsset() public view {
        assertEq(migrator.v1(), address(v1));
        assertEq(migrator.v2(), address(v2));
        assertEq(migrator.asset(), address(usdc));
        assertTrue(migrator.v1() != migrator.v2());
    }

    /// @dev A caller-supplied fake pair used to redeem nothing and deposit the
    /// migrator's USDC into the attacker's vault. 50 donated USDC stays put.
    function test_donatedUsdcCannotBeDrainedByFakeVaults() public {
        uint256 donated = 50e6;
        usdc.mint(address(migrator), donated);
        address attacker = makeAddr("attacker");
        DrainVault fakeV1 = new DrainVault(address(usdc), attacker, donated);
        DrainVault fakeV2 = new DrainVault(address(usdc), attacker, donated);
        assertEq(migrator.v1(), address(v1));
        assertEq(migrator.v2(), address(v2));

        vm.prank(attacker);
        (bool ok,) = address(migrator)
            .call(
                abi.encodeWithSignature(
                    "migrate(address,address,uint256,uint256,uint256)",
                    address(fakeV1),
                    address(fakeV2),
                    donated,
                    uint256(1),
                    uint256(1)
                )
            );
        assertTrue(!ok, "caller-supplied vaults");
        assertEq(usdc.balanceOf(address(migrator)), donated);
        assertEq(usdc.balanceOf(attacker), 0);

        vm.prank(attacker);
        vm.expectRevert(TestnetMigrator.ZeroShares.selector);
        migrator.migrate(type(uint256).max, 1, 1);
        assertEq(usdc.balanceOf(address(migrator)), donated);
        assertEq(usdc.balanceOf(attacker), 0);

        _fund(user, 10e6);
        _deposit(user, 10e6);
        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        (uint256 assets, uint256 out) = migrator.migrate(type(uint256).max, 1, 1);
        vm.stopPrank();
        assertEq(assets, 10e6);
        assertEq(out, 10e6);
        assertEq(v2.balanceOf(user), 10e6);
        assertEq(usdc.balanceOf(address(migrator)), donated);
        assertEq(usdc.balanceOf(attacker), 0);
        assertEq(usdc.allowance(address(migrator), address(v2)), 0);
    }

    function test_minSharesOutZeroRevertsBeforeRedeem() public {
        _fund(user, 10e6);
        _deposit(user, 10e6);
        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        vm.expectRevert(TestnetMigrator.MinShares.selector);
        migrator.migrate(10e6, 10, 0);
        vm.stopPrank();
        assertEq(v1.redeemCalls(), 0);
        assertEq(v1.balanceOf(user), 10e6);
        _assertEmpty();
    }

    function test_oneWeiUsdcDonationDoesNotBrickTheNextCall() public {
        usdc.mint(address(migrator), 1);
        _donateThenMigrateTwice();
        assertEq(usdc.balanceOf(address(migrator)), 1);
    }

    function test_oneWeiV1ShareDonationDoesNotBrickTheNextCall() public {
        v1.mint(address(migrator), 1);
        _donateThenMigrateTwice();
        assertEq(v1.balanceOf(address(migrator)), 1);
    }

    function test_oneWeiV2ShareDonationDoesNotBrickTheNextCall() public {
        v2.mint(address(migrator), 1);
        _donateThenMigrateTwice();
        assertEq(v2.balanceOf(address(migrator)), 1);
    }

    function test_reentrancyReverts() public {
        _fund(user, 10e6);
        _deposit(user, 10e6);
        v1.setAttack(address(migrator));
        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        migrator.migrate(10e6, 1, 1);
        vm.stopPrank();
        assertEq(v1.balanceOf(user), 10e6);
        _assertEmpty();
    }

    function test_rejectsOtherChainsAndEther() public {
        uint256[3] memory chains = [uint256(1), 10, 8453];
        for (uint256 i = 0; i < chains.length; i++) {
            uint256 chainId = chains[i];
            vm.chainId(chainId);
            vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.WrongChain.selector, chainId));
            new TestnetMigrator(address(v1), address(v2));
            vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.WrongChain.selector, chainId));
            migrator.quote(user, 1);
            vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.WrongChain.selector, chainId));
            vm.prank(user);
            migrator.migrate(1, 0, 1);
        }

        vm.chainId(31337);
        vm.expectRevert(TestnetMigrator.NoCustody.selector);
        (bool ok,) = address(migrator).call{value: 1}("");
        ok;
    }

    function test_scriptRefusesAMismatchedManifestAndBroadcastWithoutTheFlag() public {
        MigrateV1ToV2 script = new MigrateV1ToV2();
        assertFalse(script.broadcastAllowed());
        vm.expectRevert(abi.encodeWithSelector(MigrateV1ToV2.ManifestMismatch.selector, address(1), address(2)));
        script.matchOrRevert(address(1), address(2));
        script.matchOrRevert(address(1), address(1));
        script.assertMigratorCode(address(migrator), address(v1), address(v2));
        vm.expectRevert(abi.encodeWithSelector(MigrateV1ToV2.UnexpectedMigrator.selector, address(v1)));
        script.assertMigratorCode(address(v1), address(v1), address(v2));

        MockVault other = new MockVault(address(usdc));
        TestnetMigrator wrong = new TestnetMigrator(address(v1), address(other));
        assertEq(wrong.v1(), address(v1));
        assertEq(wrong.v2(), address(other));
        assertEq(wrong.asset(), address(usdc));
        assertTrue(address(wrong).codehash != address(migrator).codehash);
        vm.expectRevert(abi.encodeWithSelector(MigrateV1ToV2.UnexpectedMigrator.selector, address(wrong)));
        script.assertMigratorCode(address(wrong), address(v1), address(v2));
        script.assertMigratorCode(address(wrong), address(v1), address(other));
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_amounts(uint256 depositAssets, uint256 leave, uint256 minOut) public {
        depositAssets = bound(depositAssets, 2, 500_000e6);
        leave = bound(leave, 1, depositAssets - 1);
        _fund(user, depositAssets);
        _deposit(user, depositAssets);
        uint256 moved = depositAssets - leave;
        minOut = bound(minOut, 1, moved);

        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        (uint256 assets, uint256 out) = migrator.migrate(moved, 10, minOut);
        vm.stopPrank();

        assertEq(assets, moved);
        assertEq(out, moved);
        assertEq(v1.balanceOf(user), leave);
        assertEq(v2.balanceOf(user), moved);
        assertEq(v1.balanceOf(address(migrator)), 0);
        _assertEmpty();
    }

    function _donateThenMigrateTwice() internal {
        _fund(user, 20e6);
        _deposit(user, 20e6);
        vm.startPrank(user);
        v1.approve(address(migrator), type(uint256).max);
        migrator.migrate(10e6, 100, 1);
        migrator.migrate(type(uint256).max, 100, 1);
        vm.stopPrank();
        assertEq(v1.balanceOf(user), 0);
        assertEq(v2.balanceOf(user), 20e6);
    }

    function _fund(address to, uint256 amount) internal {
        usdc.mint(to, amount);
    }

    function _deposit(address to, uint256 amount) internal {
        vm.startPrank(to);
        usdc.approve(address(v1), amount);
        v1.deposit(amount, to);
        vm.stopPrank();
    }

    function _assertEmpty() internal view {
        assertEq(usdc.balanceOf(address(migrator)), 0);
        assertEq(v1.balanceOf(address(migrator)), 0);
        assertEq(v2.balanceOf(address(migrator)), 0);
        assertEq(usdc.allowance(address(migrator), address(v2)), 0);
    }
}

/// @notice Live v1 vault plus a v2 deployed by {DeployTestnet.dryRunFor}. No broadcast.
contract TestnetMigratorForkTest is Test {
    using stdJson for string;

    uint256 internal constant FORK_BLOCK = 66_747_767;
    address internal constant LIVE_V1 = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;
    /// @dev Chainlink USDC/USD staleness used by the deposit hook (25 hours).
    uint256 internal constant STALENESS = 90_000;

    TestnetVault internal v1;
    TestnetVault internal v2;
    TestnetMigrator internal migrator;
    TestnetDeployment internal system;
    address internal user;
    string internal liveBefore;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, FORK_BLOCK);
        liveBefore = vm.readFile("./deployments/base-sepolia.json");
        v1 = TestnetVault(liveBefore.readAddress(".vault"));
        assertEq(address(v1), LIVE_V1);
        system = new DeployTestnet()
            .dryRunFor(
                makeAddr("migrator-owner"),
                makeAddr("migrator-guardian"),
                makeAddr("migrator-allocator"),
                makeAddr("migrator-proposer2")
            );
        v2 = TestnetVault(system.vault);
        migrator = new TestnetMigrator(address(v1), address(v2));
        user = makeAddr("v1-holder");
        assertEq(v1.asset(), v2.asset());
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore);
    }

    function test_liveV1HasNoPermit() public view {
        (bool ok, bytes memory data) = address(v1).staticcall(abi.encodeWithSignature("DOMAIN_SEPARATOR()"));
        assertTrue(!ok || data.length < 32, "DOMAIN_SEPARATOR");
        (ok, data) = address(v1).staticcall(abi.encodeWithSignature("nonces(address)", user));
        assertTrue(!ok || data.length < 32, "nonces");
        (ok, data) = address(v1)
            .staticcall(
                abi.encodeWithSignature(
                    "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
                    user,
                    address(migrator),
                    1,
                    0,
                    0,
                    bytes32(0),
                    bytes32(0)
                )
            );
        assertTrue(!ok || data.length == 0, "permit");
    }

    function test_forkPartialThenFull() public {
        uint256 startAssets = v1.totalAssets();
        uint256 startSupply = v1.totalSupply();
        _mintAndDeposit(2_000e6);
        assertEq(v1.totalAssets(), startAssets + 2_000e6);
        assertEq(v1.balanceOf(user), 2_000e6);

        vm.startPrank(user);
        IERC20(address(v1)).approve(address(migrator), type(uint256).max);
        (uint256 assets, uint256 out) = migrator.migrate(800e6, 10, 800e6);
        assertEq(assets, 800e6, "partial assets");
        assertEq(out, 800e6, "partial v2 shares");
        assertEq(v1.balanceOf(user), 1_200e6);
        assertEq(v1.totalAssets(), startAssets + 1_200e6);
        assertEq(v1.totalSupply(), startSupply + 1_200e6);

        (assets, out) = migrator.migrate(type(uint256).max, 10, 1_200e6);
        vm.stopPrank();

        assertEq(assets, 1_200e6, "full assets");
        assertEq(out, 1_200e6, "full v2 shares");
        assertEq(v1.balanceOf(user), 0);
        assertEq(v2.balanceOf(user), 2_000e6);
        assertEq(v2.convertToAssets(v2.balanceOf(user)), 2_000e6);
        assertEq(v1.totalAssets(), startAssets, "v1 assets back to the seed");
        assertEq(v1.totalSupply(), startSupply, "v1 supply back to the seed");
        _log("partial-then-full", 2_000e6, 2_000e6, 2_000e6);
        _assertEmpty();
        _liveUntouched();
    }

    function test_forkSlippageLeavesTheShares() public {
        _mintAndDeposit(1_000e6);
        uint256 shares = v1.balanceOf(user);
        uint256 assetsBefore = v1.totalAssets();
        vm.startPrank(user);
        IERC20(address(v1)).approve(address(migrator), shares);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.Slippage.selector, shares, type(uint256).max));
        migrator.migrate(shares, 10, type(uint256).max);
        vm.stopPrank();
        assertEq(v1.balanceOf(user), shares);
        assertEq(v1.totalAssets(), assetsBefore);
        _assertEmpty();
    }

    function test_forkCapRevertsBeforeRedeem() public {
        _blockedWhenV2IsClosed(true, false, false);
    }

    function test_forkPauseRevertsBeforeRedeem() public {
        _blockedWhenV2IsClosed(false, true, false);
    }

    function test_forkStaleFeedRevertsBeforeRedeem() public {
        _blockedWhenV2IsClosed(false, false, true);
    }

    function test_forkRedeemAllPullsAave() public {
        _mintAndDeposit(5_000e6);
        address allocator = liveBefore.readAddress(".allocator");
        address strategy = liveBefore.readAddress(".strategy");
        AllocatorGuard guard = AllocatorGuard(liveBefore.readAddress(".allocatorGuard"));
        assertTrue(guard.allocators(allocator), "live allocator");
        vm.warp(block.timestamp + 1 days);
        _pushToFloor(guard, allocator, strategy);
        vm.warp(block.timestamp + 1 days);
        _pushToFloor(guard, allocator, strategy);

        uint256 shares = v1.balanceOf(user);
        uint256 preview = v1.convertToAssets(shares);
        uint256 idle = v1.totalIdle();
        assertGt(preview, idle, "the redeem has to pull Aave");
        // Two epoch warps are older than the 25h feed. Refresh it so v2's hook
        // still accepts the deposit. v1 redeem does not read the feed.
        vm.mockCall(
            TestnetConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(1e8), uint256(1), block.timestamp, uint80(1))
        );
        assertGe(v2.maxDeposit(user), preview);

        vm.startPrank(user);
        IERC20(address(v1)).approve(address(migrator), shares);
        (uint256 assets, uint256 out) = migrator.migrate(type(uint256).max, 10, 1);
        vm.stopPrank();

        assertEq(v1.balanceOf(user), 0);
        assertLe(assets, preview);
        assertApproxEqAbs(assets, preview, 2, "Aave rounding");
        assertApproxEqAbs(v2.convertToAssets(out), assets, 2);
        assertGt(out, 0);
        _log("aave-redeem-all", shares, assets, out);
        console2.log("preview", preview);
        console2.log("idle before", idle);
        _assertEmpty();
        _liveUntouched();
    }

    /// forge-config: default.fuzz.runs = 16
    function testFuzz_forkAmounts(uint256 amount) public {
        amount = bound(amount, 1e6, 10_000e6);
        _mintAndDeposit(amount);
        uint256 shares = v1.balanceOf(user);
        vm.startPrank(user);
        IERC20(address(v1)).approve(address(migrator), shares);
        (uint256 assets, uint256 out) = migrator.migrate(type(uint256).max, 10, amount * 99 / 100);
        vm.stopPrank();
        assertEq(v1.balanceOf(user), 0);
        assertApproxEqAbs(assets, amount, 2);
        assertApproxEqAbs(v2.convertToAssets(out), assets, 2);
        _assertEmpty();
        _liveUntouched();
    }

    function test_scriptDryRunDoesNotWriteTheLiveManifest() public {
        new MigrateV1ToV2().run();
        _liveUntouched();
    }

    function _blockedWhenV2IsClosed(bool cap, bool pause, bool stale) internal {
        _mintAndDeposit(1_000e6);
        uint256 shares = v1.balanceOf(user);
        uint256 assetsBefore = v1.totalAssets();
        if (cap) {
            uint256 capAssets = v2.totalAssets();
            vm.prank(system.guardian);
            GuardianModule(system.guardianModule).lowerCap(capAssets);
        }
        if (pause) {
            vm.prank(system.guardian);
            GuardianModule(system.guardianModule).pauseDeposits();
        }
        if (stale) {
            vm.mockCall(
                TestnetConstants.USDC_USD_FEED,
                abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
                abi.encode(uint80(1), int256(1e8), uint256(1), block.timestamp - STALENESS - 1, uint80(1))
            );
        }
        assertEq(v2.maxDeposit(user), 0);
        vm.startPrank(user);
        IERC20(address(v1)).approve(address(migrator), shares);
        vm.stopPrank();
        _expectBlocked(shares);
        assertEq(v1.balanceOf(user), shares);
        assertEq(v1.totalAssets(), assetsBefore);
        _assertEmpty();
        _liveUntouched();
    }

    function _expectBlocked(uint256 shares) internal {
        uint256 expected = v1.convertToAssets(shares);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TestnetMigrator.DepositUnavailable.selector, expected, 0));
        migrator.migrate(shares, 10, 1);
    }

    function _pushToFloor(AllocatorGuard guard, address allocator, address strategy) internal {
        uint256 assets = v1.totalAssets();
        uint256 idle = v1.totalIdle();
        uint256 debt = v1.totalDebt();
        uint256 floor = (assets * guard.minIdleBps()) / 10_000;
        uint256 budget = (assets * guard.epochMoveBps()) / 10_000;
        uint256 spent = block.timestamp >= guard.epochStart() + 1 days ? 0 : guard.movedThisEpoch();
        uint256 epochRoom = budget > spent ? budget - spent : 0;
        uint256 room = idle > floor ? idle - floor : 0;
        if (room > epochRoom) room = epochRoom;
        // Stay one wei under the budget. The guard reverts when `delta + spent` is above it.
        if (room > 1) room -= 1;
        require(room > 0, "no epoch room");
        vm.prank(allocator);
        guard.setTargetDebt(strategy, debt + room, 10);
    }

    function _mintAndDeposit(uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", user, amount));
        require(ok, "mint");
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(v1), amount);
        v1.deposit(amount, user);
        vm.stopPrank();
    }

    function _assertEmpty() internal view {
        assertEq(IERC20(v1.asset()).balanceOf(address(migrator)), 0);
        assertEq(v1.balanceOf(address(migrator)), 0);
        assertEq(v2.balanceOf(address(migrator)), 0);
        assertEq(IERC20(v1.asset()).allowance(address(migrator), address(v2)), 0);
    }

    function _liveUntouched() internal view {
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore);
    }

    function _log(string memory label, uint256 shares, uint256 assets, uint256 v2Shares) internal view {
        console2.log(label);
        console2.log("v1 shares", shares);
        console2.log("assets", assets);
        console2.log("v2 shares", v2Shares);
        console2.log("migrator usdc", IERC20(v1.asset()).balanceOf(address(migrator)));
    }
}

contract MockAsset {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockVault {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    address public asset;
    uint256 public room = type(uint256).max;
    uint256 public sharesBps = 10_000;
    uint256 public short;
    uint256 public redeemCalls;
    address public attackMigrator;

    constructor(address asset_) {
        asset = asset_;
    }

    function setRoom(uint256 room_) external {
        room = room_;
    }

    function setSharesBps(uint256 bps) external {
        sharesBps = bps;
    }

    function setShort(uint256 short_) external {
        short = short_;
    }

    function setAttack(address migrator) external {
        attackMigrator = migrator;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (attackMigrator != address(0)) {
            address migrator = attackMigrator;
            attackMigrator = address(0);
            TestnetMigrator(payable(migrator)).migrate(amount, 1, 1);
        }
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function convertToAssets(uint256 shares) public pure returns (uint256) {
        return shares;
    }

    function maxDeposit(address) external view returns (uint256) {
        return room;
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        if (assets == 0 || assets > room || receiver == address(0)) revert("bad deposit");
        require(MockAsset(asset).transferFrom(msg.sender, address(this), assets), "pull");
        shares = (assets * sharesBps) / 10_000;
        if (shares == 0) revert("no shares");
        balanceOf[receiver] += shares;
    }

    function redeem(uint256 shares, address receiver, address owner_, uint256 maxLoss)
        external
        returns (uint256 assets)
    {
        redeemCalls++;
        if (shares == 0 || shares > balanceOf[owner_] || receiver == address(0) || maxLoss > 10_000) {
            revert("bad redeem");
        }
        balanceOf[owner_] -= shares;
        assets = convertToAssets(shares);
        if (short > 0 && assets > short) {
            if (short > (assets * maxLoss) / 10_000) revert("TooMuchLoss");
            assets -= short;
        }
        require(MockAsset(asset).transfer(receiver, assets), "pay");
    }
}

/// @dev Reports `loot` assets from `redeem` without paying them, then `deposit`
/// pulls that amount from the caller. This is the donation-drain pair.
contract DrainVault {
    address public asset;
    address public thief;
    uint256 public loot;

    constructor(address asset_, address thief_, uint256 loot_) {
        asset = asset_;
        thief = thief_;
        loot = loot_;
    }

    function balanceOf(address) external view returns (uint256) {
        return loot;
    }

    function allowance(address, address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function approve(address, uint256) external pure returns (bool) {
        return true;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return true;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return true;
    }

    function convertToAssets(uint256) external view returns (uint256) {
        return loot;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function redeem(uint256, address, address, uint256) external view returns (uint256) {
        return loot;
    }

    function deposit(uint256 amount, address) external returns (uint256) {
        require(MockAsset(asset).transferFrom(msg.sender, thief, amount), "drain");
        return amount;
    }
}
