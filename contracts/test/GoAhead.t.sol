// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {SepoliaManifestJson} from "../src/testnet/SepoliaManifestJson.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {DeployTestnet} from "../script/DeployTestnet.s.sol";
import {DeployVaultLens} from "../script/DeployVaultLens.s.sol";
import {EnableTestnetKeeper} from "../script/EnableTestnetKeeper.s.sol";
import {PrepareV2Keeper} from "../script/PrepareV2Keeper.s.sol";
import {RestoreSepoliaV1} from "../script/RestoreSepoliaV1.s.sol";
import {VerifyKeeperAndV2} from "../script/VerifyKeeperAndV2.s.sol";
import {VerifyLiveSepolia} from "../script/VerifyLiveSepolia.s.sol";
import {WriteSepoliaManifest} from "../script/WriteSepoliaManifest.s.sol";

uint256 constant GO_AHEAD_BLOCK = 66_747_767;

/// @notice Broadcast gates. No RPC.
contract GoAheadGuardTest is Test {
    function test_keeperBroadcastRefusesMainnetAndNeedsTheFlag() public {
        EnableTestnetKeeper script = new EnableTestnetKeeper();
        assertFalse(script.broadcastAllowed());
        vm.setEnv("VERIYIELD_ENABLE_KEEPER", "true");
        assertTrue(script.broadcastAllowed());

        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(EnableTestnetKeeper.MainnetBlocked.selector);
        script.run();
    }

    function test_verifyRefusesBroadcastContextByRefusingMainnetFirst() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        VerifyKeeperAndV2 script = new VerifyKeeperAndV2();
        vm.expectRevert(VerifyKeeperAndV2.MainnetBlocked.selector);
        script.run();
    }

    function test_manifestWriteIsOptIn() public {
        DeployTestnet deploy = new DeployTestnet();
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
        assertFalse(deploy.writesLiveManifest());
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "true");
        assertTrue(deploy.writesLiveManifest());
        assertEq(SepoliaManifest.outputPath(false), "./deployments/base-sepolia.next.json");
        assertEq(SepoliaManifest.outputPath(true), "./deployments/base-sepolia.json");
    }

    function test_broadcastKeyIgnoresAGenericPrivateKey() public {
        // One writer for this name. `vm.setEnv` is process-wide, so parallel
        // copies of this check race. `PRIVATE_KEY` is set and must not count.
        vm.setEnv("PRIVATE_KEY", "0x2");
        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0");
        DeployTestnet deploy = new DeployTestnet();
        EnableTestnetKeeper enabler = new EnableTestnetKeeper();
        PrepareV2Keeper keeper = new PrepareV2Keeper();
        DeployVaultLens lens = new DeployVaultLens();
        vm.expectRevert(DeployTestnet.TestnetKeyRequired.selector);
        deploy.requireBroadcastKey();
        vm.expectRevert(EnableTestnetKeeper.TestnetKeyRequired.selector);
        enabler.requireBroadcastKey();
        vm.expectRevert(PrepareV2Keeper.TestnetKeyRequired.selector);
        keeper.requireBroadcastKey();
        vm.expectRevert(DeployVaultLens.TestnetKeyRequired.selector);
        lens.requireBroadcastKey();

        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0x1");
        deploy.requireBroadcastKey();
        enabler.requireBroadcastKey();
        keeper.requireBroadcastKey();
        lens.requireBroadcastKey();

        vm.setEnv("VERIYIELD_TESTNET_PRIVATE_KEY", "0");
        vm.expectRevert(DeployTestnet.TestnetKeyRequired.selector);
        deploy.requireBroadcastKey();
        vm.expectRevert(EnableTestnetKeeper.TestnetKeyRequired.selector);
        enabler.requireBroadcastKey();
        vm.expectRevert(PrepareV2Keeper.TestnetKeyRequired.selector);
        keeper.requireBroadcastKey();
        vm.expectRevert(DeployVaultLens.TestnetKeyRequired.selector);
        lens.requireBroadcastKey();
    }

    function test_namedTl72MaskIs7303AndTheGrantDropsDebtPurchaser() public pure {
        assertEq(VaultRoles.SPEC_NAMED_TL72, 7303);
        assertEq(VaultRoles.TL72_ROLES, 3207);
        assertTrue(7431 != VaultRoles.SPEC_NAMED_TL72);
        assertTrue(7431 != VaultRoles.TL72_ROLES);
        assertEq(7431, 7303 - VaultRoles.MAX_DEBT_MANAGER + VaultRoles.DEPOSIT_LIMIT_MANAGER);
    }
}

/// @notice Dry-run of the keeper grant against the live vault. No broadcast.
contract EnableKeeperForkTest is Test {
    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, GO_AHEAD_BLOCK);
        vm.setEnv("VERIYIELD_ENABLE_KEEPER", "false");
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
        vm.setEnv("VERIYIELD_KEEPER", "0x0000000000000000000000000000000000000000");
        vm.setEnv("VERIYIELD_MANIFEST", "./deployments/base-sepolia.json");
        vm.setEnv("VERIYIELD_KEEPER_PHASE", "schedule");
    }

    function test_dryRunSchedulesAndExecutesAfterSixtySeconds() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        EnableTestnetKeeper script = new EnableTestnetKeeper();
        vm.setEnv("VERIYIELD_KEEPER_PHASE", "schedule");
        address keeper = script.run();

        VerifyLiveSepolia.Manifest memory live = new VerifyLiveSepolia().manifest();
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        assertFalse(guard.allocators(keeper));
        VerifyKeeperAndV2 early = new VerifyKeeperAndV2();
        vm.expectRevert(abi.encodeWithSelector(VerifyKeeperAndV2.CheckFailed.selector, "keeper allocator"));
        early.checkKeeper(keeper);
        bytes32 id = script.operationId(live.timelock72, live.allocatorGuard, keeper);
        uint256 readyAt = TimelockController(payable(live.timelock72)).getTimestamp(id);
        assertEq(readyAt, block.timestamp + TestnetConstants.DELAY);

        vm.setEnv("VERIYIELD_KEEPER", Strings.toHexString(keeper));
        vm.setEnv("VERIYIELD_KEEPER_PHASE", "execute");
        vm.warp(readyAt - 1);
        vm.expectRevert(abi.encodeWithSelector(EnableTestnetKeeper.DelayPending.selector, readyAt));
        script.run();

        vm.warp(readyAt);
        script.run();
        assertTrue(guard.allocators(keeper));
        assertEq(IERC20Balance.usdc(live.usdc, keeper), 0);

        VerifyKeeperAndV2 verify = new VerifyKeeperAndV2();
        verify.checkMask();
        verify.checkKeeper(keeper);
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        TestnetKeeper(payable(keeper)).preview();

        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
    }

    function test_scheduleTwiceWithoutAKeeperRevertsInsteadOfDeployingAnother() public {
        vm.recordLogs();
        EnableTestnetKeeper script = new EnableTestnetKeeper();
        vm.setEnv("VERIYIELD_KEEPER", "0x0000000000000000000000000000000000000000");
        vm.setEnv("VERIYIELD_KEEPER_PHASE", "schedule");
        address first = script.runWith("schedule", address(0));
        vm.expectRevert(abi.encodeWithSelector(EnableTestnetKeeper.KeeperGrantPending.selector, first));
        script.runWith("schedule", address(0));
        assertFalse(AllocatorGuard(new VerifyLiveSepolia().manifest().allocatorGuard).allocators(first));
    }

    function test_scheduleRefusesWhenTheProposerAlreadyDeployedAKeeper() public {
        EnableTestnetKeeper script = new EnableTestnetKeeper();
        VerifyLiveSepolia.Manifest memory live = new VerifyLiveSepolia().manifest();
        address proposer = GuardianModule(live.guardianModule).OWNER_SAFE();
        vm.prank(proposer);
        TestnetKeeper created = new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard);
        script.scheduleStep(
            false, proposer, live, address(created), script.grantCalldata(live.allocatorGuard, address(created)), script.SALT()
        );
        vm.expectRevert(abi.encodeWithSelector(EnableTestnetKeeper.KeeperGrantPending.selector, address(created)));
        script.runWith("schedule", address(0));
    }

    function test_scheduleWhenThatKeeperIsAlreadyAnAllocatorDoesNotDeployAnother() public {
        EnableTestnetKeeper script = new EnableTestnetKeeper();
        VerifyLiveSepolia.Manifest memory live = new VerifyLiveSepolia().manifest();
        address proposer = GuardianModule(live.guardianModule).OWNER_SAFE();
        vm.prank(proposer);
        TestnetKeeper created = new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard);
        bytes memory grant = script.grantCalldata(live.allocatorGuard, address(created));
        script.scheduleStep(false, proposer, live, address(created), grant, script.SALT());
        script.warpAndExecute(proposer, live, address(created), grant, script.SALT(), true);
        assertTrue(AllocatorGuard(live.allocatorGuard).allocators(address(created)));
        vm.setEnv("VERIYIELD_KEEPER", "0x0000000000000000000000000000000000000000");
        address again = script.runWith("schedule", address(0));
        assertEq(again, address(created));
        assertTrue(AllocatorGuard(live.allocatorGuard).allocators(again));
        assertEq(script.runWith("confirm", address(created)), address(created));
        vm.expectRevert(abi.encodeWithSelector(EnableTestnetKeeper.NotAllocator.selector, address(0xBEEF)));
        script.runWith("confirm", address(0xBEEF));
    }
}

/// @notice Current Base Sepolia, not the pinned block. The v1 keeper is already an allocator.
contract EnableKeeperLatestForkTest is Test {
    address internal constant LIVE_KEEPER = 0x50fbcf3d2BF63C923b8f710A82AA919714B06513;

    function test_liveKeeperIsAlreadyEnabledOnTheCurrentFork() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc);
        vm.setEnv("VERIYIELD_ENABLE_KEEPER", "false");
        vm.setEnv("VERIYIELD_KEEPER", "0x0000000000000000000000000000000000000000");
        vm.setEnv("VERIYIELD_MANIFEST", "./deployments/base-sepolia.json");
        vm.setEnv("VERIYIELD_KEEPER_PHASE", "all");
        string memory before = vm.readFile("./deployments/base-sepolia.json");

        EnableTestnetKeeper script = new EnableTestnetKeeper();
        address keeper = script.run();
        assertEq(keeper, LIVE_KEEPER);
        assertTrue(AllocatorGuard(new VerifyLiveSepolia().manifest().allocatorGuard).allocators(keeper));
        assertEq(script.runWith("confirm", keeper), keeper);
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
    }
}

library IERC20Balance {
    function usdc(address token, address who) internal view returns (uint256 bal) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        require(ok && data.length >= 32, "balance");
        bal = abi.decode(data, (uint256));
    }
}

/// @notice v2 checks against a fresh deploy on the pinned fork. The live manifest stays.
contract VerifyV2ForkTest is Test, TestnetDeployer {
    function test_freshV2PassesAndTheLiveManifestIsNotTheTarget() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, GO_AHEAD_BLOCK);
        string memory before = vm.readFile("./deployments/base-sepolia.json");

        uint256 seed = TestnetConstants.SEED;
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), seed));
        require(ok, "seed mint");
        TestnetDeployment memory deployed = _deploy(
            address(this), makeAddr("go-owner"), makeAddr("go-guardian"), makeAddr("go-allocator"), seed, makeAddr("go-proposer2")
        );
        SepoliaManifest.System memory system = SepoliaManifest.fromDeployment(deployed, address(0));
        VerifyKeeperAndV2 verify = new VerifyKeeperAndV2();
        verify.checkV2System(system);
        verify.checkMask();

        system.owner = system.deployer;
        vm.expectRevert(abi.encodeWithSelector(VerifyKeeperAndV2.CheckFailed.selector, "owner is deployer"));
        verify.checkV2System(system);

        string memory rendered = new SepoliaManifestJson().render(
            TestnetConstants.CHAIN_ID, false, SepoliaManifest.fromDeployment(deployed, address(0))
        );
        vm.writeFile("./deployments/base-sepolia.v2check.json", rendered);
        verify.checkV2("./deployments/base-sepolia.v2check.json");
        vm.expectRevert(abi.encodeWithSelector(VerifyKeeperAndV2.CheckFailed.selector, "live path"));
        verify.checkV2("./deployments/base-sepolia.json");
        vm.removeFile("./deployments/base-sepolia.v2check.json");
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        assertEq(TestnetVault(deployed.vault).roles(deployed.timelock72), VaultRoles.TL72_ROLES);
        assertTrue(GuardianModule(deployed.guardianModule).OWNER_SAFE() != deployed.deployer);
    }
}

/// @notice Manifest rendering from a broadcast artifact. No RPC and no live-file write.
contract SepoliaManifestTest is Test {
    using stdJson for string;

    function setUp() public {
        vm.setEnv("VERIYIELD_MANIFEST_OUT", "./deployments/fixture-sepolia-next.json");
        vm.setEnv("VERIYIELD_PROPOSER2", "0x0000000000000000000000000000000000000000");
        vm.setEnv("VERIYIELD_MIGRATOR", "0x0000000000000000000000000000000000000000");
        vm.setEnv("VERIYIELD_V1_VAULT", "0x0000000000000000000000000000000000000000");
        vm.setEnv("VERIYIELD_V1_KEEPER", "0x0000000000000000000000000000000000000000");
    }

    function test_artifactBecomesACandidateAndLeavesTheLiveFile() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        string memory fixture = _fixture();
        vm.writeFile("./deployments/fixture-broadcast.json", fixture);

        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
        vm.setEnv("VERIYIELD_BROADCAST_ARTIFACT", "./deployments/fixture-broadcast.json");
        vm.setEnv("VERIYIELD_KEEPER", "0x00000000000000000000000000000000000000ee");
        string memory dest = writer.run();
        assertEq(dest, "./deployments/fixture-sepolia-next.json");

        string memory out = vm.readFile(dest);
        assertEq(out.readUint(".chainId"), 84532);
        assertFalse(out.readBool(".broadcast"));
        assertEq(out.readAddress(".vault"), address(0x21));
        assertEq(out.readAddress(".strategy"), address(0x61));
        assertEq(out.readAddress(".timelock48"), address(0x11));
        assertEq(out.readAddress(".timelock72"), address(0x12));
        assertEq(out.readAddress(".guardian"), address(0xB1));
        assertEq(out.readAddress(".guardianModule"), address(0x31));
        assertEq(out.readAddress(".allocator"), address(0xC1));
        assertEq(out.readAddress(".allocatorGuard"), address(0x81));
        assertEq(out.readAddress(".proposer2"), address(0xA2));
        assertEq(out.readAddress(".owner"), address(0xA1));
        assertEq(out.readAddress(".deployer"), address(0xD1));
        assertEq(out.readAddress(".keeper"), address(0xEE));
        assertEq(out.readAddress(".hook"), address(0x51));
        assertEq(out.readAddress(".reporter"), address(0x71));
        assertEq(out.readAddress(".roleManager"), address(0x91));
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);

        vm.removeFile("./deployments/fixture-sepolia-next.json");
        vm.removeFile("./deployments/fixture-broadcast.json");
    }

    function test_keeperOnlyCopyDoesNotReplaceTheLiveManifest() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.setEnv("VERIYIELD_BROADCAST_ARTIFACT", "");
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
        vm.setEnv("VERIYIELD_KEEPER", "0x00000000000000000000000000000000000000ee");
        string memory dest = writer.run();
        string memory out = vm.readFile(dest);
        assertEq(out.readAddress(".vault"), before.readAddress(".vault"));
        assertEq(out.readAddress(".keeper"), address(0xEE));
        assertFalse(out.readBool(".broadcast"));
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        vm.removeFile(dest);
    }

    function test_wrongChainArtifactReverts() public {
        vm.writeFile("./deployments/fixture-broadcast-bad.json", '{"chain":1,"transactions":[]}');
        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.expectRevert(abi.encodeWithSelector(WriteSepoliaManifest.WrongArtifactChain.selector, uint256(1)));
        writer.fromArtifact("./deployments/fixture-broadcast-bad.json");
        vm.removeFile("./deployments/fixture-broadcast-bad.json");
    }

    function test_runWithoutAnInputReverts() public {
        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.setEnv("VERIYIELD_BROADCAST_ARTIFACT", "");
        vm.setEnv("VERIYIELD_KEEPER", "0x0000000000000000000000000000000000000000");
        vm.expectRevert(WriteSepoliaManifest.NothingToWrite.selector);
        writer.run();
    }

    function test_dryRunArtifactCannotReplaceTheLiveManifest() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        string memory path = "./deployments/fixture-broadcast-dry.json";
        vm.writeFile(path, _fixture());
        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.expectRevert(WriteSepoliaManifest.BroadcastReceiptsMissing.selector);
        writer.runWith(true, path, address(0), "");
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        vm.removeFile(path);
    }

    function test_failedReceiptCannotReplaceTheLiveManifest() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        string memory path = "./deployments/fixture-broadcast-fail.json";
        vm.writeFile(path, _withReceipts(_fixture(), true));
        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.expectRevert(abi.encodeWithSelector(WriteSepoliaManifest.BroadcastReceiptFailed.selector, uint256(10)));
        writer.runWith(true, path, address(0), "");
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        vm.removeFile(path);
    }

    function test_codeLessAddressesCannotReplaceTheLiveManifest() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        string memory path = "./deployments/fixture-broadcast-nocode.json";
        vm.writeFile(path, _withReceipts(_fixture(), false));
        vm.chainId(TestnetConstants.CHAIN_ID);
        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        vm.expectRevert(abi.encodeWithSelector(WriteSepoliaManifest.NoCode.selector, "vault", address(0x21)));
        writer.runWith(true, path, address(0), "");
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        vm.removeFile(path);
    }

    function test_successfulReceiptsAndCodeCanReplaceTheLiveManifest() public {
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        string memory path = "./deployments/fixture-broadcast-ok.json";
        string memory dest = "./deployments/fixture-broadcast-ok-out.json";
        vm.writeFile(path, _withReceipts(_fixture(), false));
        vm.chainId(TestnetConstants.CHAIN_ID);
        _etchManifestCode();
        string memory writtenTo = new WriteSepoliaManifest().runWith(true, path, address(0), dest);
        string memory written = vm.readFile(writtenTo);
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        assertEq(writtenTo, dest);
        assertEq(written.readAddress(".vault"), address(0x21));
        assertEq(written.readAddress(".strategy"), address(0x61));
        assertTrue(written.readBool(".broadcast"));
        vm.removeFile(path);
        vm.removeFile(dest);
    }

    function test_realActorsAreBroadcastAndTheAnvilKeeperIsNotWritten() public {
        string memory dest = "./deployments/fixture-real-next.json";
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        string memory writtenTo = new WriteSepoliaManifest().runWithActors(
            false,
            "",
            _addr("0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc"),
            _addr("0x76360b6e54132e35f009ba5c9467221093b33f75"),
            _addr("0xde26205a831414cd11e2d94fe58daff629c1b848"),
            _addr("0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2"),
            _addr("0x50fbcf3d2bf63c923b8f710a82aa919714b06513"),
            dest
        );
        string memory out = vm.readFile(writtenTo);
        assertEq(writtenTo, dest);
        assertTrue(out.readBool(".broadcast"));
        assertEq(out.readAddress(".proposer2"), _addr("0x76360b6e54132e35f009ba5c9467221093b33f75"));
        assertEq(out.readAddress(".migrator"), _addr("0xde26205a831414cd11e2d94fe58daff629c1b848"));
        assertEq(out.readAddress(".v1Vault"), _addr("0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2"));
        assertEq(out.readAddress(".v1Keeper"), _addr("0x50fbcf3d2bf63c923b8f710a82aa919714b06513"));
        assertEq(out.readAddressOr(".keeper", address(0)), address(0));
        assertTrue(_contains(out, "v2 keeper is not set"));
        assertFalse(_contains(out, "9965507d1a55bcc2695c58ba16fb37d819b0a4dc"));
        assertFalse(_contains(out, "9965507D1a55bcC2695C58ba16FB37d819B0A4dc"));
        assertEq(out.readAddress(".vault"), before.readAddress(".vault"));
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
        vm.removeFile(dest);
    }

    function test_anvilProposerIsNotRecordedAndStaysADryRun() public {
        string memory dest = new WriteSepoliaManifest().runWithActors(
            false,
            "",
            address(0xEE),
            _addr("0x15d34aaf54267db7d7c367839aaf71a00a2c6a65"),
            address(0),
            address(0),
            address(0),
            ""
        );
        string memory out = vm.readFile(dest);
        assertFalse(out.readBool(".broadcast"));
        assertEq(out.readAddress(".keeper"), address(0xEE));
        assertEq(out.readAddressOr(".proposer2", address(0)), address(0));
        assertFalse(_contains(out, "15d34aaf54267db7d7c367839aaf71a00a2c6a65"));
        vm.removeFile(dest);
    }

    function test_artifactRecordsTheMigrator() public {
        string memory path = "./deployments/fixture-broadcast-migrator.json";
        vm.writeFile(path, _fixtureWith(string.concat(",", _create("TestnetMigrator", "0x00000000000000000000000000000000000000e1", "[]"))));
        SepoliaManifest.System memory system = new WriteSepoliaManifest().fromArtifact(path);
        assertEq(system.migrator, address(0xE1));
        assertEq(system.proposer2, address(0xA2));
        assertEq(system.vault, address(0x21));
        vm.removeFile(path);
    }

    function test_committedCandidateRecordsDeployedV2() public view {
        string memory out = vm.readFile("./deployments/base-sepolia.next.json");
        assertEq(out.readUint(".chainId"), 84532);
        assertTrue(out.readBool(".broadcast"));
        assertEq(out.readAddress(".vault"), _addr("0xf12bbafe6c26c402af2c056080bf2bd682e040d0"));
        assertEq(out.readAddress(".strategy"), _addr("0xf601913951b09889067badc2ebd582ec9366db46"));
        assertEq(out.readAddress(".hook"), _addr("0x8e9ee4fb5df8896cab08fef0052babdc9f3c18b7"));
        assertEq(out.readAddress(".sequencerBypass"), _addr("0xb8fa33ab616c825ae7aec069dd2a8b9d0df6bd88"));
        assertEq(out.readAddress(".guardianModule"), _addr("0x919fc3584d159f512279447f723e8a8fa2d8c3fd"));
        assertEq(out.readAddress(".allocatorGuard"), _addr("0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae"));
        assertEq(out.readAddress(".reporter"), _addr("0x0d0eed81ade020a29eb483d660d73162f5ba550f"));
        assertEq(out.readAddress(".roleManager"), _addr("0x8d81219a877117a613f2ce6af68ef843cf1de325"));
        assertEq(out.readAddress(".timelock48"), _addr("0xf0039755b96fc96351c2c8e6637d0de0958ffeca"));
        assertEq(out.readAddress(".timelock72"), _addr("0xcb417c1fd988f13b82202dca146a2f3c03a768c2"));
        assertEq(out.readAddress(".owner"), _addr("0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"));
        assertEq(out.readAddress(".proposer2"), _addr("0x76360b6e54132e35f009ba5c9467221093b33f75"));
        assertEq(out.readAddress(".guardian"), _addr("0xb1d573af3cd813530858e675a977dc9d29e51d89"));
        assertEq(out.readAddress(".allocator"), _addr("0x269ff19bf193af132ce31f906c94febb25383a4c"));
        assertEq(out.readAddress(".usdc"), _addr("0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f"));
        assertEq(out.readAddress(".usdcUsdFeed"), _addr("0xd30e2101a97dcbaebcbc04f14c3f624e67a35165"));
        assertEq(out.readAddress(".migrator"), _addr("0xde26205a831414cd11e2d94fe58daff629c1b848"));
        assertEq(out.readAddress(".v1Vault"), _addr("0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2"));
        assertEq(out.readAddress(".v1Keeper"), _addr("0x50fbcf3d2bf63c923b8f710a82aa919714b06513"));
        assertEq(out.readAddress(".deployer"), _addr("0x578edca76bea1d0c7a3542b003fee8a462f813a5"));
        assertEq(out.readAddressOr(".keeper", address(0)), address(0));
        assertTrue(_contains(out, "v2 keeper is not set"));
        assertFalse(_contains(out, "9965507d1a55bcc2695c58ba16fb37d819b0a4dc"));
        assertEq(
            vm.readFile("./deployments/base-sepolia.json").readAddress(".vault"),
            _addr("0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2")
        );
    }

    function _fixtureWith(string memory extra) internal pure returns (string memory) {
        return string.concat(_fixtureBody(), extra, "]}");
    }

    function _addr(string memory hexed) internal pure returns (address) {
        bytes memory s = bytes(hexed);
        uint160 acc;
        for (uint256 i = 2; i < s.length; i++) {
            uint8 c = uint8(s[i]);
            uint8 d = c >= 97 ? c - 87 : c >= 65 ? c - 55 : c - 48;
            acc = acc * 16 + d;
        }
        return address(acc);
    }

    function _contains(string memory haystack, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(haystack);
        bytes memory n = bytes(needle);
        if (n.length == 0 || h.length < n.length) return false;
        for (uint256 i = 0; i <= h.length - n.length; i++) {
            bool same = true;
            for (uint256 j = 0; j < n.length && same; j++) {
                if (h[i + j] != n[j]) same = false;
            }
            if (same) return true;
        }
        return false;
    }

    function _withReceipts(string memory fixture, bool failLast) internal view returns (string memory) {
        uint256 n;
        for (uint256 i = 0; i < 64; i++) {
            if (!vm.keyExistsJson(fixture, string.concat(".transactions[", vm.toString(i), "]"))) break;
            n++;
        }
        string memory receipts = "[";
        for (uint256 i = 0; i < n; i++) {
            if (i != 0) receipts = string.concat(receipts, ",");
            bool failed = failLast && i + 1 == n;
            receipts = string.concat(receipts, failed ? '{"status":"0x0"}' : '{"status":"0x1"}');
        }
        receipts = string.concat(receipts, "]");
        bytes memory raw = bytes(fixture);
        bytes memory head = new bytes(raw.length - 1);
        for (uint256 i = 0; i < head.length; i++) head[i] = raw[i];
        return string.concat(string(head), ',"receipts":', receipts, "}");
    }

    function _etchManifestCode() internal {
        bytes memory code = hex"00";
        address[10] memory created = [
            address(0x11),
            address(0x12),
            address(0x21),
            address(0x31),
            address(0x41),
            address(0x51),
            address(0x61),
            address(0x71),
            address(0x81),
            address(0x91)
        ];
        for (uint256 i = 0; i < created.length; i++) vm.etch(created[i], code);
        vm.etch(TestnetConstants.USDC, code);
        vm.etch(TestnetConstants.AAVE_POOL, code);
        vm.etch(TestnetConstants.AUSDC, code);
        vm.etch(TestnetConstants.USDC_USD_FEED, code);
    }

    function _fixture() internal pure returns (string memory) {
        return _fixtureWith("");
    }

    function _fixtureBody() internal pure returns (string memory) {
        return string.concat(
            '{"chain":84532,"transactions":[',
            _create(
                "VeriYieldTimelock",
                "0x0000000000000000000000000000000000000011",
                '["60",["0x00000000000000000000000000000000000000a1","0x00000000000000000000000000000000000000a2"],["0x00000000000000000000000000000000000000a1"],"0x00000000000000000000000000000000000000d1","60"]'
            ),
            ",",
            '{"transactionType":"CALL","contractName":"VeriYieldTimelock","contractAddress":"0x0000000000000000000000000000000000000011"},',
            _create(
                "VeriYieldTimelock",
                "0x0000000000000000000000000000000000000012",
                '["60",["0x00000000000000000000000000000000000000a1","0x00000000000000000000000000000000000000a2"],["0x00000000000000000000000000000000000000a1"],"0x00000000000000000000000000000000000000d1","60"]'
            ),
            ",",
            _create("TestnetVault", "0x0000000000000000000000000000000000000021", "[]"),
            ",",
            _create(
                "GuardianModule",
                "0x0000000000000000000000000000000000000031",
                '["0x00000000000000000000000000000000000000a1","0x00000000000000000000000000000000000000b1","0x0000000000000000000000000000000000000021","0x0000000000000000000000000000000000000011","0x0000000000000000000000000000000000000012","0x00000000000000000000000000000000000000d1",true,false]'
            ),
            ",",
            _create("TestnetSequencerBypass", "0x0000000000000000000000000000000000000041", "[]"),
            ",",
            _create("OracleDepositHook", "0x0000000000000000000000000000000000000051", "[]"),
            ",",
            _create("TestnetDirectAaveStrategy", "0x0000000000000000000000000000000000000061", "[]"),
            ",",
            _create("Reporter", "0x0000000000000000000000000000000000000071", "[]"),
            ",",
            _create(
                "AllocatorGuard",
                "0x0000000000000000000000000000000000000081",
                '["0x0000000000000000000000000000000000000021","0x0000000000000000000000000000000000000031","0x0000000000000000000000000000000000000012","0x00000000000000000000000000000000000000c1","0x0000000000000000000000000000000000000061"]'
            ),
            ",",
            _create("VeriYieldRoleManager", "0x0000000000000000000000000000000000000091", "[]")
        );
    }

    function _create(string memory name, string memory addr, string memory args) internal pure returns (string memory) {
        return string.concat(
            '{"transactionType":"CREATE","contractName":"',
            name,
            '","contractAddress":"',
            addr,
            '","arguments":',
            args,
            ',"transaction":{"from":"0x00000000000000000000000000000000000000d1"}}'
        );
    }
}

/// @notice Restoring the live file only accepts the known v1 snapshot. No RPC.
contract RestoreSepoliaV1Test is Test {
    function test_restoreRequiresTheV1VaultAndABroadcastSnapshot() public {
        string memory live = "./deployments/base-sepolia.json";
        string memory before = vm.readFile(live);
        string memory snapshot = "./deployments/restore-snapshot-test.json";
        RestoreSepoliaV1 restore = new RestoreSepoliaV1();

        vm.writeFile(snapshot, '{"vault":"0x0000000000000000000000000000000000000001","broadcast":true}');
        vm.expectRevert(abi.encodeWithSelector(RestoreSepoliaV1.SnapshotVaultMismatch.selector, address(1)));
        restore.runWith(true, snapshot);
        assertEq(vm.readFile(live), before);

        vm.writeFile(snapshot, '{"vault":"0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2","broadcast":false}');
        vm.expectRevert(RestoreSepoliaV1.SnapshotNotBroadcast.selector);
        restore.runWith(true, snapshot);
        assertEq(vm.readFile(live), before);

        vm.writeFile(snapshot, before);
        restore.runWith(true, snapshot);
        assertEq(vm.readFile(live), before);
        vm.removeFile(snapshot);
    }
}

/// @notice The committed candidate is the deployed v2 system. Latest Base Sepolia, not the pin.
contract CandidateManifestForkTest is Test {
    function test_candidateManifestPassesV2Checks() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc);
        string memory before = vm.readFile("./deployments/base-sepolia.json");
        new VerifyKeeperAndV2().checkV2("./deployments/base-sepolia.next.json");
        assertEq(vm.readFile("./deployments/base-sepolia.json"), before);
    }
}
