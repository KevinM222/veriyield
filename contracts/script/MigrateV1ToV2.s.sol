// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment} from "../src/testnet/TestnetDeployer.sol";
import {TestnetMigrator} from "../src/testnet/TestnetMigrator.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {DeployTestnet} from "./DeployTestnet.s.sol";

/// @notice Dry-run a v1 to v2 share migration. Nothing is broadcast unless
/// `forge script` is passed `--broadcast` AND `VERIYIELD_MIGRATE=true`.
///
/// The dry-run forks Base Sepolia, reads the live v1 vault from
/// `deployments/base-sepolia.json`, deploys a simulated v2 with
/// {DeployTestnet.dryRunFor} (or uses `VERIYIELD_V2_VAULT` when that address
/// matches `VERIYIELD_V2_MANIFEST`), and migrates a freshly deposited position.
/// It does not write the live manifest and it does not read a private key.
///
/// A broadcast reads `VERIYIELD_TESTNET_PRIVATE_KEY` only, never logs it, and
/// reverts unless `VERIYIELD_V1_VAULT` is the live manifest vault and
/// `VERIYIELD_V2_VAULT` is the vault in the v2 manifest. Chain 8453 reverts
/// even when `VERIYIELD_ALLOW_MAINNET` is set. `PRIVATE_KEY` is not read.
///
/// v1 has no EIP-2612 permit. The broadcast approves the migrator, then calls
/// `migrate`. The migrator is constructed with v1, v2, and their asset pinned.
/// `migrate` does not take vault addresses. `VERIYIELD_MIGRATE_SHARES` defaults
/// to the full balance. v2 shares are minted to the signer. `VERIYIELD_MIGRATOR`,
/// when set, must be this contract's runtime code with those same immutables.
/// `maxLoss` is at most 100 bps and `minSharesOut` must be greater than 0.
contract MigrateV1ToV2 is Script {
    using stdJson for string;

    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BroadcastRefused();
    error TestnetKeyRequired();
    error ManifestMismatch(address given, address expected);
    error LiveManifestChanged();
    error SeedMissing();
    error UnexpectedMigrator(address who);
    error MaxLoss(uint256 bps);
    error MinShares();

    uint256 internal constant SAMPLE = 1_000e6;

    function run() external {
        bool broadcasting = _broadcasting();
        uint256 chainId = vm.getChainId();
        if (chainId == 8453) revert MainnetBlocked();
        if (!broadcasting && chainId != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        chainId = vm.getChainId();
        if (chainId == 8453) revert MainnetBlocked();
        if (broadcasting) {
            if (chainId != TestnetConstants.CHAIN_ID) revert WrongChain(chainId);
            if (!broadcastAllowed()) revert BroadcastRefused();
            _broadcast();
            return;
        }
        _simulate();
    }

    /// @notice Explicit go-ahead. `--broadcast` alone does not send.
    function broadcastAllowed() public view returns (bool) {
        return vm.envOr("VERIYIELD_MIGRATE", false);
    }

    /// @notice Revert unless the address the operator named is the one in the manifest.
    function matchOrRevert(address given, address expected) public pure {
        if (given != expected) revert ManifestMismatch(given, expected);
    }

    function _simulate() internal {
        string memory livePath = SepoliaManifest.livePath();
        bytes32 before = keccak256(bytes(vm.readFile(livePath)));
        address v1 = vm.readFile(livePath).readAddress(".vault");
        address givenV1 = vm.envOr("VERIYIELD_V1_VAULT", address(0));
        if (givenV1 != address(0)) matchOrRevert(givenV1, v1);

        address v2 = _v2ForDryRun(v1);
        TestnetMigrator migrator = new TestnetMigrator(v1, v2);
        address holder = makeAddr("migrate-holder");
        _mint(holder, SAMPLE);
        vm.startPrank(holder);
        IERC20(TestnetConstants.USDC).approve(v1, SAMPLE);
        TestnetVault(v1).deposit(SAMPLE, holder);
        uint256 shares = TestnetVault(v1).balanceOf(holder);
        IERC20(v1).approve(address(migrator), shares);
        (uint256 preview,, uint256 room) = migrator.quote(holder, shares);
        (uint256 assets, uint256 out) = migrator.migrate(type(uint256).max, 10, preview * 99 / 100);
        vm.stopPrank();

        console2.log("dry-run");
        console2.log("v1", v1);
        console2.log("v2", v2);
        console2.log("migrator", address(migrator));
        console2.log("v1 shares", shares);
        console2.log("preview", preview);
        console2.log("v2 room", room);
        console2.log("assets", assets);
        console2.log("v2 shares", out);
        console2.log("migrator usdc", IERC20(TestnetConstants.USDC).balanceOf(address(migrator)));
        if (IERC20(TestnetConstants.USDC).balanceOf(address(migrator)) != 0) revert LiveManifestChanged();
        if (TestnetVault(v1).balanceOf(address(migrator)) != 0) revert LiveManifestChanged();
        if (TestnetVault(v2).balanceOf(address(migrator)) != 0) revert LiveManifestChanged();
        if (keccak256(bytes(vm.readFile(livePath))) != before) revert LiveManifestChanged();
        console2.log("live manifest unchanged");
    }

    function _v2ForDryRun(address v1) internal returns (address v2) {
        address given = vm.envOr("VERIYIELD_V2_VAULT", address(0));
        if (given != address(0)) {
            _requireV2Manifest(given);
            return given;
        }
        TestnetDeployment memory system = new DeployTestnet()
            .dryRunFor(
                makeAddr("migrate-owner"),
                makeAddr("migrate-guardian"),
                makeAddr("migrate-allocator"),
                makeAddr("migrate-proposer2")
            );
        v2 = system.vault;
        if (v2 == v1 || v2 == address(0)) revert ManifestMismatch(v2, v1);
        console2.log("v2 is a dry-run deploy, not a manifest address");
    }

    function _broadcast() internal {
        uint256 key = _broadcastKey();
        address holder = vm.addr(key);
        address v1 = vm.envAddress("VERIYIELD_V1_VAULT");
        address v2 = vm.envAddress("VERIYIELD_V2_VAULT");
        matchOrRevert(v1, vm.readFile(SepoliaManifest.livePath()).readAddress(".vault"));
        _requireV2Manifest(v2);

        uint256 shares = vm.envOr("VERIYIELD_MIGRATE_SHARES", type(uint256).max);
        uint256 maxLoss = vm.envOr("VERIYIELD_MAX_LOSS_BPS", uint256(10));
        if (maxLoss > 100) revert MaxLoss(maxLoss);
        address existing = vm.envOr("VERIYIELD_MIGRATOR", address(0));
        uint256 balance = TestnetVault(v1).balanceOf(holder);
        uint256 amount = shares == type(uint256).max ? balance : shares;
        uint256 minOut = _minOut(v1, v2, amount);
        if (amount > 0 && minOut == 0) revert MinShares();
        if (existing != address(0)) assertMigratorCode(existing, v1, v2);

        vm.startBroadcast(key);
        TestnetMigrator migrator =
            existing == address(0) ? new TestnetMigrator(v1, v2) : TestnetMigrator(payable(existing));
        if (amount > 0) {
            IERC20(v1).approve(address(migrator), amount);
            migrator.migrate(shares, maxLoss, minOut);
        }
        vm.stopBroadcast();

        console2.log("migrator", address(migrator));
        console2.log("holder", holder);
        console2.log("v1 shares", amount);
        console2.log("minSharesOut", minOut);
        if (amount == 0) console2.log("holder has no v1 shares; migrator deployed only");
    }

    /// @notice Revert unless `existing` is this compilation of {TestnetMigrator}
    /// pinned to `v1Vault` and `v2Vault`.
    ///
    /// Solidity writes immutables into the runtime code, so `type(TestnetMigrator).runtimeCode`
    /// (immutables zeroed) does not hash to a deployed migrator. The expected hash is a
    /// deployment with the same v1 and v2. The v1, v2, and asset immutables are read
    /// back as well. `v1Vault` on a broadcast is the live manifest vault
    /// `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`.
    ///
    /// Checked before the v1 approval. The probe is created by this script, outside
    /// `startBroadcast`, so it is not a transaction.
    function assertMigratorCode(address existing, address v1Vault, address v2Vault) public {
        TestnetMigrator probe = new TestnetMigrator(v1Vault, v2Vault);
        if (existing.codehash != address(probe).codehash) revert UnexpectedMigrator(existing);
        TestnetMigrator pinned = TestnetMigrator(payable(existing));
        if (pinned.v1() != v1Vault || pinned.v2() != v2Vault || pinned.asset() != probe.asset()) {
            revert UnexpectedMigrator(existing);
        }
    }

    function _minOut(address v1, address v2, uint256 amount) internal view returns (uint256 minOut) {
        if (vm.envExists("VERIYIELD_MIN_SHARES_OUT")) return vm.envUint("VERIYIELD_MIN_SHARES_OUT");
        if (amount == 0) return 0;
        uint256 assets = TestnetVault(v1).convertToAssets(amount);
        return TestnetVault(v2).convertToShares(assets) * 99 / 100;
    }

    function _requireV2Manifest(address v2) internal view {
        string memory path = vm.envOr("VERIYIELD_V2_MANIFEST", SepoliaManifest.candidatePath());
        address expected = vm.readFile(path).readAddress(".vault");
        matchOrRevert(v2, expected);
    }

    function _mint(address to, uint256 amount) internal {
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (ok) return;
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert SeedMissing();
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }

    /// @dev Only `VERIYIELD_TESTNET_PRIVATE_KEY`, and only from the broadcast path.
    function _broadcastKey() internal view returns (uint256 key) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) revert TestnetKeyRequired();
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            if (named == 0) revert TestnetKeyRequired();
            return named;
        } catch {
            revert TestnetKeyRequired();
        }
    }
}
