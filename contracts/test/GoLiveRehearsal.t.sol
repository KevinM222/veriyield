// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment} from "../src/testnet/TestnetDeployer.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {DeployTestnet} from "../script/DeployTestnet.s.sol";
import {EnableTestnetKeeper} from "../script/EnableTestnetKeeper.s.sol";
import {ReportV1Remainder} from "../script/ReportV1Remainder.s.sol";
import {RestoreSepoliaV1} from "../script/RestoreSepoliaV1.s.sol";
import {VerifyKeeperAndV2} from "../script/VerifyKeeperAndV2.s.sol";
import {VerifyLiveSepolia} from "../script/VerifyLiveSepolia.s.sol";
import {WriteSepoliaManifest} from "../script/WriteSepoliaManifest.s.sol";

// Whole v2 go-live path on the pinned Base Sepolia fork. No broadcast.
// Throwaway actors, faucet-funded deployer, candidate manifest only.
uint256 constant REHEARSAL_BLOCK = 66_747_767;

contract GoLiveRehearsalForkTest is Test {
    using stdJson for string;
    using Strings for address;

    uint256 internal constant DEPOSIT = 1_000e6;
    string internal constant ARTIFACT = "./deployments/rehearsal-broadcast.json";

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, REHEARSAL_BLOCK);
    }

    function test_v1RemainderAtThePinMatchesTheLiveVault() public {
        ReportV1Remainder.Remainder memory left = new ReportV1Remainder().read();
        assertEq(left.totalAssets, 10e6, "v1 totalAssets");
        assertEq(left.totalSupply, 10e6, "v1 totalSupply");
        assertEq(left.idle, 6_000_001, "v1 idle");
        assertEq(left.debt, 3_999_999, "v1 debt");
        assertEq(left.burnedShares, 10e6, "v1 burn");
        assertEq(left.otherShares, 0, "v1 other shares");
        assertGt(left.pricePerShare, 0);
    }

    function test_rehearsalDeploysV2GrantsKeeperAndExits() public {
        string memory liveBefore = vm.readFile("./deployments/base-sepolia.json");
        (TestnetDeployment memory system, string memory dest) = _deployCandidate(liveBefore);
        address keeper = _grantKeeper(dest, system);
        _depositPokeShutdownRedeem(system, keeper);
        _revokeKeeper(system, keeper);
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore, "live manifest changed");
        vm.removeFile(dest);
        vm.removeFile(ARTIFACT);
    }

    function _deployCandidate(string memory liveBefore)
        internal
        returns (TestnetDeployment memory system, string memory dest)
    {
        address liveVault = liveBefore.readAddress(".vault");
        system = new DeployTestnet().dryRunFor(
            makeAddr("rehearsal-owner"),
            makeAddr("rehearsal-guardian"),
            makeAddr("rehearsal-allocator"),
            makeAddr("rehearsal-proposer2")
        );
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore, "deploy wrote the live manifest");
        assertTrue(system.ownerSafe != system.deployer, "owner is deployer");
        assertEq(system.ownerSafe, makeAddr("rehearsal-owner"));
        assertEq(system.guardian, makeAddr("rehearsal-guardian"));
        assertEq(system.deployer, makeAddr("sepolia-deployer"));
        assertTrue(system.proposer2 != address(0) && system.proposer2 != system.deployer);

        WriteSepoliaManifest writer = new WriteSepoliaManifest();
        _writeArtifact(system);
        _assertArtifact(writer, system);

        dest = "./deployments/rehearsal-next.json";
        writer.writeCandidateTo(ARTIFACT, dest);
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore, "manifest write replaced live");
        string memory next = vm.readFile(dest);
        assertEq(next.readAddress(".vault"), system.vault);
        assertEq(next.readAddress(".guardianModule"), system.guardianModule);
        assertEq(next.readAddress(".owner"), system.ownerSafe);
        assertFalse(next.readBool(".broadcast"));
        string memory changes = writer.diff(liveBefore, next);
        assertTrue(_contains(changes, "->"), "diff has no change");
        assertTrue(_contains(changes, system.vault.toHexString()), "diff misses v2 vault");
        assertTrue(_contains(changes, liveVault.toHexString()), "diff misses v1 vault");

        VerifyKeeperAndV2 verify = new VerifyKeeperAndV2();
        verify.checkMask();
        verify.checkV2(dest);
    }

    function _assertArtifact(WriteSepoliaManifest writer, TestnetDeployment memory system) internal view {
        SepoliaManifest.System memory parsed = writer.fromArtifact(ARTIFACT);
        assertEq(parsed.vault, system.vault, "artifact vault");
        assertEq(parsed.strategy, system.strategy, "artifact strategy");
        assertEq(parsed.timelock72, system.timelock72, "artifact timelock");
        assertEq(parsed.proposer2, system.proposer2, "artifact proposer2");
        assertEq(parsed.deployer, system.deployer, "artifact deployer");
    }

    function _grantKeeper(string memory, TestnetDeployment memory system) internal returns (address keeper) {
        EnableTestnetKeeper enabler = new EnableTestnetKeeper();
        VerifyLiveSepolia.Manifest memory bound = _bound(system);
        keeper = enabler.deployKeeper(false, bound);
        bytes memory propose = abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper));
        enabler.scheduleStep(false, system.ownerSafe, bound, keeper, propose, enabler.SALT());
        TimelockController tl = TimelockController(payable(bound.timelock72));
        vm.warp(block.timestamp + tl.getMinDelay());
        vm.startPrank(system.ownerSafe);
        tl.execute(bound.allocatorGuard, 0, propose, bytes32(0), enabler.SALT());
        vm.stopPrank();
        vm.prank(system.guardian);
        AllocatorGuard(system.allocatorGuard).confirmAllocator(keeper);
        assertTrue(AllocatorGuard(system.allocatorGuard).allocators(keeper), "keeper not granted");
        assertEq(address(TestnetKeeper(payable(keeper)).vault()), system.vault, "keeper vault drifted");
        assertEq(address(TestnetKeeper(payable(keeper)).guard()), system.allocatorGuard, "keeper guard drifted");
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(keeper), 0);
        assertEq(keeper.balance, 0);
    }

    function _depositPokeShutdownRedeem(TestnetDeployment memory system, address keeper) internal {
        TestnetVault vault = TestnetVault(system.vault);
        address user = makeAddr("rehearsal-user");
        _mint(user, DEPOSIT);
        vm.recordLogs();
        _deposit(vault, user);
        _pokeWithinCaps(system, keeper, vault);
        _shutAndRedeem(system, vault, user, keeper);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_saw(logs, keccak256("Deposit(address,address,uint256,uint256)")), "missing Deposit");
        assertTrue(_saw(logs, keccak256("Reported(uint256,uint256)")), "missing Reported");
        assertTrue(_saw(logs, keccak256("Allocated(uint256,uint256)")), "missing Allocated");
        assertTrue(_saw(logs, keccak256("Withdraw(address,address,address,uint256,uint256)")), "missing Withdraw");
    }

    function _deposit(TestnetVault vault, address user) internal {
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(vault), DEPOSIT);
        vault.deposit(DEPOSIT, user);
        vm.stopPrank();
        assertEq(vault.balanceOf(user), DEPOSIT);
    }

    function _pokeWithinCaps(TestnetDeployment memory system, address keeper, TestnetVault vault) internal {
        uint256 assets = vault.totalAssets();
        AllocatorGuard guard = AllocatorGuard(system.allocatorGuard);
        uint256 budget = (assets * guard.epochMoveBps()) / BaseConstants.BPS;
        uint256 minIdle = (assets * guard.minIdleBps()) / BaseConstants.BPS;
        uint256 debtBefore = vault.totalDebt();
        (bool reported, bool allocated) = TestnetKeeper(payable(keeper)).poke();
        assertTrue(reported, "poke did not report");
        assertTrue(allocated, "poke did not allocate");
        uint256 increase = vault.totalDebt() - debtBefore;
        assertGt(increase, 0, "allocate moved nothing");
        assertLe(guard.movedThisEpoch(), budget, "epoch cap");
        assertLe(increase, budget, "increase above cap");
        assertGe(vault.totalIdle(), minIdle, "idle under the floor");
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(keeper), 0, "keeper took tokens");
    }

    function _shutAndRedeem(TestnetDeployment memory system, TestnetVault vault, address user, address keeper) internal {
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(system.strategy);
        assertGt(IERC20(TestnetConstants.AUSDC).balanceOf(address(strategy)), 0);
        vm.prank(system.guardian);
        GuardianModule(system.guardianModule).shutdownStrategy(address(strategy));
        assertTrue(strategy.isShutdown(), "strategy not shut down");
        uint256 aTokens = IERC20(TestnetConstants.AUSDC).balanceOf(address(strategy));
        vm.prank(system.guardian);
        GuardianModule(system.guardianModule).emergencyWithdraw(address(strategy), aTokens);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(address(strategy)), 0, "aToken left on strategy");

        uint256 shares = vault.maxRedeem(user);
        assertEq(shares, vault.balanceOf(user));
        uint256 quote = vault.convertToAssets(shares);
        uint256 usdcBefore = IERC20(TestnetConstants.USDC).balanceOf(user);
        vm.prank(user);
        uint256 paid = vault.redeem(shares, user, user, BaseConstants.MAX_LOSS_BPS);
        assertEq(vault.balanceOf(user), 0, "user shares left");
        assertEq(vault.totalSupply(), TestnetConstants.SEED, "supply is not the seed");
        assertEq(vault.balanceOf(BaseConstants.BURN), TestnetConstants.SEED, "burn drifted");
        assertGt(paid, 0);
        assertLe(paid, quote);
        assertApproxEqAbs(paid, DEPOSIT, 20, "user was not repaid");
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(user) - usdcBefore, paid);
        assertApproxEqAbs(vault.totalAssets(), TestnetConstants.SEED, 1_000, "v2 assets drifted off the seed");
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(keeper), 0);
    }

    function _revokeKeeper(TestnetDeployment memory system, address keeper) internal {
        EnableTestnetKeeper enabler = new EnableTestnetKeeper();
        VerifyLiveSepolia.Manifest memory bound = _bound(system);
        enabler.scheduleStep(false, system.ownerSafe, bound, keeper, enabler.revokeCalldata(keeper), enabler.REVOKE_SALT());
        enabler.warpAndExecute(
            system.ownerSafe, bound, keeper, enabler.revokeCalldata(keeper), enabler.REVOKE_SALT(), false
        );
        assertFalse(AllocatorGuard(system.allocatorGuard).allocators(keeper), "keeper still allocator");
    }

    function _bound(TestnetDeployment memory system) internal pure returns (VerifyLiveSepolia.Manifest memory bound) {
        bound.vault = system.vault;
        bound.strategy = system.strategy;
        bound.reporter = system.reporter;
        bound.allocatorGuard = system.allocatorGuard;
        bound.guardianModule = system.guardianModule;
        bound.timelock72 = system.timelock72;
    }

    function test_restorePrintsTheDiffAndDoesNotReplaceTheLiveFile() public {
        string memory liveBefore = vm.readFile("./deployments/base-sepolia.json");
        vm.writeFile(new RestoreSepoliaV1().snapshotPath(), liveBefore);
        vm.setEnv("VERIYIELD_ROLLBACK", "false");
        vm.setEnv("VERIYIELD_WRITE_MANIFEST", "false");
        RestoreSepoliaV1 restore = new RestoreSepoliaV1();
        assertFalse(restore.replacesLive());
        restore.run();
        assertEq(vm.readFile("./deployments/base-sepolia.json"), liveBefore);
        vm.removeFile(restore.snapshotPath());
    }

    function _writeArtifact(TestnetDeployment memory d) internal {
        string memory body = string.concat(
            '{"chain":84532,"transactions":[',
            _timelockTx(d.timelock48, d.ownerSafe, d.proposer2, d.deployer),
            ",",
            _timelockTx(d.timelock72, d.ownerSafe, d.proposer2, d.deployer),
            ",",
            _named("TestnetVault", d.vault, d.deployer),
            ",",
            _guardianTx(d),
            ","
        );
        vm.writeFile(ARTIFACT, body);
        vm.writeLine(
            ARTIFACT,
            string.concat(
                _named("TestnetSequencerBypass", d.sequencerBypass, d.deployer),
                ",",
                _named("OracleDepositHook", d.hook, d.deployer),
                ",",
                _named("TestnetDirectAaveStrategy", d.strategy, d.deployer),
                ",",
                _named("Reporter", d.reporter, d.deployer),
                ",",
                _guardTx(d),
                ",",
                _named("VeriYieldRoleManager", d.roleManager, d.deployer),
                "]}"
            )
        );
    }

    function _timelockTx(address created, address owner, address proposer2, address deployer)
        internal
        pure
        returns (string memory)
    {
        string memory args = string.concat(
            '["60",["',
            owner.toHexString(),
            '","',
            proposer2.toHexString(),
            '"],["',
            owner.toHexString(),
            '"],"',
            deployer.toHexString(),
            '","60"]'
        );
        return _namedArgs("VeriYieldTimelock", created, args, deployer);
    }

    function _guardianTx(TestnetDeployment memory d) internal pure returns (string memory) {
        string memory args = string.concat(
            '["',
            d.ownerSafe.toHexString(),
            '","',
            d.guardian.toHexString(),
            '","',
            d.vault.toHexString(),
            '","',
            d.timelock48.toHexString(),
            '","',
            d.timelock72.toHexString(),
            '","',
            d.deployer.toHexString(),
            '",true,false]'
        );
        return _namedArgs("GuardianModule", d.guardianModule, args, d.deployer);
    }

    function _guardTx(TestnetDeployment memory d) internal pure returns (string memory) {
        string memory args = string.concat(
            '["',
            d.vault.toHexString(),
            '","',
            d.guardianModule.toHexString(),
            '","',
            d.timelock72.toHexString(),
            '","',
            d.allocator.toHexString(),
            '","',
            d.strategy.toHexString(),
            '"]'
        );
        return _namedArgs("AllocatorGuard", d.allocatorGuard, args, d.deployer);
    }

    function _named(string memory name, address created, address from) internal pure returns (string memory) {
        return _namedArgs(name, created, "[]", from);
    }

    function _namedArgs(string memory name, address created, string memory args, address from)
        internal
        pure
        returns (string memory)
    {
        return string.concat(
            '{"transactionType":"CREATE","contractName":"',
            name,
            '","contractAddress":"',
            created.toHexString(),
            '","arguments":',
            args,
            ',"transaction":{"from":"',
            from.toHexString(),
            '"}}'
        );
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }

    function _saw(Vm.Log[] memory logs, bytes32 topic) internal pure returns (bool) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic) return true;
        }
        return false;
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
}
