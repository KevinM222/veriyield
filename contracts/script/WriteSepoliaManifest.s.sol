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

    uint256 internal constant MAX_TXS = 64;

    function run() external returns (string memory dest) {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        if (vm.getChainId() == BaseConstants.CHAIN_ID) revert MainnetBlocked();

        bool overwrite = vm.envOr("VERIYIELD_WRITE_MANIFEST", false);
        dest = overwrite
            ? SepoliaManifest.livePath()
            : vm.envOr("VERIYIELD_MANIFEST_OUT", SepoliaManifest.candidatePath());
        string memory artifactPath = vm.envOr("VERIYIELD_BROADCAST_ARTIFACT", string(""));
        address keeper = vm.envOr("VERIYIELD_KEEPER", address(0));

        SepoliaManifest.System memory system;
        if (bytes(artifactPath).length != 0) {
            system = fromArtifact(artifactPath);
            if (keeper != address(0)) system.keeper = keeper;
        } else if (keeper != address(0)) {
            system = fromLive();
            system.keeper = keeper;
        } else {
            revert NothingToWrite();
        }

        string memory rendered = new SepoliaManifestJson().render(TestnetConstants.CHAIN_ID, overwrite, system);
        string memory liveJson = vm.readFile(SepoliaManifest.livePath());
        console2.log("manifest diff");
        console2.log(diff(liveJson, rendered));
        vm.writeFile(dest, rendered);
        console2.log("wrote", dest);
        console2.log("vault", system.vault);
        console2.log("keeper", system.keeper);
        if (overwrite) console2.log("replaced live manifest");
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

    function readStringAt(string calldata json, string calldata key) external pure returns (string memory) {
        return json.readString(key);
    }

    function readAddressAt(string calldata json, string calldata key) external pure returns (address) {
        return json.readAddress(key);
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
        try this.readStringAt(json, key) returns (string memory parsed) {
            return (true, parsed);
        } catch {
            return (false, "");
        }
    }

    function _readAddress(string memory json, string memory key) internal view returns (bool ok, address value) {
        try this.readAddressAt(json, key) returns (address parsed) {
            return (true, parsed);
        } catch {
            return (false, address(0));
        }
    }
}
