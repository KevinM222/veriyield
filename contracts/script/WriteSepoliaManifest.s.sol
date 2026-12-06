// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {SepoliaManifestJson} from "../src/testnet/SepoliaManifestJson.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Build a Base Sepolia manifest from a Foundry broadcast artifact.
/// Writes `deployments/base-sepolia.next.json`. Replaces the live manifest only
/// when `VERIYIELD_WRITE_MANIFEST=true`. Does not broadcast and does not read
/// a private key. Chain 8453 reverts.
///
/// Replacing the live file also requires the artifact's `receipts` to be
/// non-empty, one successful receipt per transaction, and code at every
/// contract address that would be written (vault and strategy included). A
/// dry-run artifact has no successful receipts and cannot point the dashboard
/// at an address with no code.
///
/// `VERIYIELD_BROADCAST_ARTIFACT` is the `run-latest.json` from DeployTestnet.
/// Without it, the current live manifest is copied and `VERIYIELD_KEEPER` is
/// added. One of those two inputs is required.
contract WriteSepoliaManifest is Script {
    using stdJson for string;

    error BroadcastDisabled();
    error MainnetBlocked();
    error NothingToWrite();
    error Incomplete(string what);
    error WrongArtifactChain(uint256 chainId);
    error BroadcastReceiptsMissing();
    error BroadcastReceiptFailed(uint256 index);
    error NoCode(string what, address who);

    uint256 internal constant MAX_TXS = 64;

    function run() external returns (string memory dest) {
        return _run(
            vm.envOr("VERIYIELD_WRITE_MANIFEST", false),
            vm.envOr("VERIYIELD_BROADCAST_ARTIFACT", string("")),
            vm.envOr("VERIYIELD_KEEPER", address(0)),
            ""
        );
    }

    /// @notice {run} with explicit inputs. `destOverride` is where an overwrite
    /// is written when it is non-empty, so a test can exercise the live-file
    /// gates without replacing `deployments/base-sepolia.json`.
    function runWith(bool overwrite, string memory artifactPath, address keeper, string memory destOverride)
        external
        returns (string memory dest)
    {
        return _run(overwrite, artifactPath, keeper, destOverride);
    }

    function _run(bool overwrite, string memory artifactPath, address keeper, string memory destOverride)
        internal
        returns (string memory dest)
    {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();

        dest = bytes(destOverride).length != 0
            ? destOverride
            : (
                overwrite
                    ? SepoliaManifest.livePath()
                    : vm.envOr("VERIYIELD_MANIFEST_OUT", SepoliaManifest.candidatePath())
            );

        SepoliaManifest.System memory system;
        if (bytes(artifactPath).length != 0) {
            system = fromArtifact(artifactPath);
            if (keeper != address(0)) system.keeper = keeper;
            if (overwrite) _requireReceipts(vm.readFile(artifactPath));
        } else if (keeper != address(0)) {
            system = fromLive();
            system.keeper = keeper;
        } else {
            revert NothingToWrite();
        }
        if (overwrite) _requireLiveCode(system);

        string memory rendered = new SepoliaManifestJson().render(TestnetConstants.CHAIN_ID, overwrite, system);
        string memory liveJson = vm.readFile(SepoliaManifest.livePath());
        console2.log("manifest diff");
        console2.log(diff(liveJson, rendered));
        vm.writeFile(dest, rendered);
        console2.log("wrote", dest);
        console2.log("vault", system.vault);
        console2.log("keeper", system.keeper);
        if (overwrite && bytes(destOverride).length == 0) console2.log("replaced live manifest");
        else console2.log("live manifest not replaced");
    }

    /// @notice Write a candidate manifest for one artifact. Never replaces the live file.
    function writeCandidateTo(string memory artifactPath, string memory dest) external returns (string memory changes) {
        SepoliaManifest.System memory system = fromArtifact(artifactPath);
        string memory rendered = new SepoliaManifestJson().render(TestnetConstants.CHAIN_ID, false, system);
        string memory liveJson = vm.readFile(SepoliaManifest.livePath());
        changes = diff(liveJson, rendered);
        vm.writeFile(dest, rendered);
    }

    /// @notice Same diff `run` prints before it writes. The live file is not touched.
    function diff(string memory before, string memory next) public returns (string memory) {
        return new SepoliaManifestJson().diff(before, next);
    }

    function fromArtifact(string memory path) public view returns (SepoliaManifest.System memory system) {
        string memory json = vm.readFile(path);
        uint256 chainId = json.readUint(".chain");
        if (chainId != TestnetConstants.CHAIN_ID) revert WrongArtifactChain(chainId);
        system.usdc = TestnetConstants.USDC;
        system.aavePool = TestnetConstants.AAVE_POOL;
        system.aUsdc = TestnetConstants.AUSDC;
        system.usdcUsdFeed = TestnetConstants.USDC_USD_FEED;

        for (uint256 i = 0; i < MAX_TXS; i++) {
            string memory base = string.concat(".transactions[", vm.toString(i), "]");
            (bool ok, string memory kind) = _readString(json, string.concat(base, ".transactionType"));
            if (!ok) break;
            if (keccak256(bytes(kind)) != keccak256("CREATE")) continue;
            string memory name;
            (ok, name) = _readString(json, string.concat(base, ".contractName"));
            if (!ok || bytes(name).length == 0) continue;
            (bool hasAddr, address created) = _readAddress(json, string.concat(base, ".contractAddress"));
            if (!hasAddr || created == address(0)) continue;
            _take(system, json, base, name, created);
        }
        if (system.vault == address(0)) revert Incomplete("vault");
        if (system.strategy == address(0)) revert Incomplete("strategy");
        if (system.timelock48 == address(0) || system.timelock72 == address(0)) revert Incomplete("timelock");
        if (system.guardianModule == address(0) || system.allocatorGuard == address(0)) revert Incomplete("modules");
        if (system.owner == address(0) || system.deployer == address(0)) revert Incomplete("actors");
    }

    function fromLive() public view returns (SepoliaManifest.System memory system) {
        string memory json = vm.readFile(SepoliaManifest.livePath());
        system.usdc = json.readAddress(".usdc");
        system.aavePool = json.readAddress(".aavePool");
        system.aUsdc = json.readAddress(".aUsdc");
        system.usdcUsdFeed = json.readAddress(".usdcUsdFeed");
        system.vault = json.readAddress(".vault");
        system.strategy = json.readAddress(".strategy");
        system.hook = json.readAddress(".hook");
        system.sequencerBypass = json.readAddress(".sequencerBypass");
        system.guardian = json.readAddress(".guardian");
        system.guardianModule = json.readAddress(".guardianModule");
        system.allocator = json.readAddress(".allocator");
        system.allocatorGuard = json.readAddress(".allocatorGuard");
        system.reporter = json.readAddress(".reporter");
        system.roleManager = json.readAddress(".roleManager");
        system.timelock48 = json.readAddress(".timelock48");
        system.timelock72 = json.readAddress(".timelock72");
        system.proposer2 = json.readAddressOr(".proposer2", address(0));
        system.keeper = json.readAddressOr(".keeper", address(0));
        system.deployer = json.readAddressOr(".deployer", address(0));
        system.owner = json.readAddressOr(".owner", address(0));
    }

    /// @dev Successful broadcast receipts, one per transaction. A dry-run file
    /// has transactions and an empty `receipts` array.
    function _requireReceipts(string memory json) internal view {
        uint256 txs = _count(json, ".transactions");
        uint256 receipts = _count(json, ".receipts");
        if (receipts == 0 || receipts != txs) revert BroadcastReceiptsMissing();
        for (uint256 i = 0; i < receipts; i++) {
            string memory key = string.concat(".receipts[", vm.toString(i), "].status");
            if (!json.keyExists(key) || json.readUint(key) != 1) revert BroadcastReceiptFailed(i);
        }
    }

    function _count(string memory json, string memory prefix) internal view returns (uint256 n) {
        for (uint256 i = 0; i < MAX_TXS; i++) {
            if (!json.keyExists(string.concat(prefix, "[", vm.toString(i), "]"))) break;
            n++;
        }
    }

    /// @dev Fork Base Sepolia when this process is not already on chain 84532,
    /// then require code at every contract the live file would name.
    function _requireLiveCode(SepoliaManifest.System memory system) internal {
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) revert MainnetBlocked();
        _code(system.vault, "vault");
        _code(system.strategy, "strategy");
        _code(system.hook, "hook");
        _code(system.sequencerBypass, "sequencerBypass");
        _code(system.guardianModule, "guardianModule");
        _code(system.allocatorGuard, "allocatorGuard");
        _code(system.reporter, "reporter");
        _code(system.roleManager, "roleManager");
        _code(system.timelock48, "timelock48");
        _code(system.timelock72, "timelock72");
        if (system.keeper != address(0)) _code(system.keeper, "keeper");
        _code(system.usdc, "usdc");
        _code(system.aavePool, "aavePool");
        _code(system.aUsdc, "aUsdc");
        _code(system.usdcUsdFeed, "usdcUsdFeed");
    }

    function _code(address who, string memory what) internal view {
        if (who.code.length == 0) revert NoCode(what, who);
    }

    function _take(
        SepoliaManifest.System memory system,
        string memory json,
        string memory base,
        string memory name,
        address created
    ) internal view {
        bytes32 id = keccak256(bytes(name));
        if (id == keccak256("VeriYieldTimelock")) _takeTimelock(system, json, base, created);
        else if (id == keccak256("GuardianModule")) _takeGuardian(system, json, base, created);
        else if (id == keccak256("AllocatorGuard")) _takeGuard(system, json, base, created);
        else if (id == keccak256("TestnetVault")) system.vault = created;
        else if (id == keccak256("TestnetDirectAaveStrategy")) system.strategy = created;
        else if (id == keccak256("OracleDepositHook")) system.hook = created;
        else if (id == keccak256("TestnetSequencerBypass")) system.sequencerBypass = created;
        else if (id == keccak256("Reporter")) system.reporter = created;
        else if (id == keccak256("VeriYieldRoleManager")) system.roleManager = created;
        else if (id == keccak256("TestnetKeeper")) system.keeper = created;
    }

    function _takeTimelock(SepoliaManifest.System memory system, string memory json, string memory base, address created)
        internal
        view
    {
        if (system.timelock48 == address(0)) system.timelock48 = created;
        else if (system.timelock72 == address(0)) system.timelock72 = created;
        (bool hasOwner, address owner) = _readAddress(json, string.concat(base, ".arguments[1][0]"));
        if (hasOwner) system.owner = owner;
        (bool hasSecond, address second) = _readAddress(json, string.concat(base, ".arguments[1][1]"));
        if (hasSecond) system.proposer2 = second;
        (bool hasFrom, address from) = _readAddress(json, string.concat(base, ".transaction.from"));
        if (hasFrom && system.deployer == address(0)) system.deployer = from;
    }

    function _takeGuardian(SepoliaManifest.System memory system, string memory json, string memory base, address created)
        internal
        view
    {
        system.guardianModule = created;
        (bool hasGmOwner, address gmOwner) = _readAddress(json, string.concat(base, ".arguments[0]"));
        if (hasGmOwner) system.owner = gmOwner;
        (bool hasGuardian, address guardian) = _readAddress(json, string.concat(base, ".arguments[1]"));
        if (hasGuardian) system.guardian = guardian;
        (bool hasDeployer, address deployer) = _readAddress(json, string.concat(base, ".arguments[5]"));
        if (hasDeployer) system.deployer = deployer;
    }

    function _takeGuard(SepoliaManifest.System memory system, string memory json, string memory base, address created)
        internal
        view
    {
        system.allocatorGuard = created;
        (bool hasAllocator, address allocator) = _readAddress(json, string.concat(base, ".arguments[3]"));
        if (hasAllocator) system.allocator = allocator;
    }

    function _readString(string memory json, string memory key) internal view returns (bool ok, string memory value) {
        if (!json.keyExists(key)) return (false, "");
        return (true, json.readString(key));
    }

    function _readAddress(string memory json, string memory key) internal view returns (bool ok, address value) {
        if (!json.keyExists(key)) return (false, address(0));
        return (true, json.readAddress(key));
    }
}
