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
import {EnableTestnetKeeper} from "../script/EnableTestnetKeeper.s.sol";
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
        vm.setEnv("VERIYIELD_MANIFEST_OUT", "./deployments/base-sepolia.next.json");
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
        assertEq(dest, "./deployments/base-sepolia.next.json");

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

        vm.removeFile("./deployments/base-sepolia.next.json");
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

    function _fixture() internal pure returns (string memory) {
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
            _create("VeriYieldRoleManager", "0x0000000000000000000000000000000000000091", "[]"),
            "]}"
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
