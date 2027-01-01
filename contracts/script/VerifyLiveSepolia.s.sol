// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";

/// @notice Read-only check of the live Base Sepolia vault in `deployments/base-sepolia.json`.
/// Forks https://sepolia.base.org unless the script is already on chain 84532.
/// Reverts on chain 8453 and in a broadcast context. Sends no transactions.
contract VerifyLiveSepolia is Script {
    using stdJson for string;

    error BroadcastDisabled();
    error MainnetBlocked();
    error CheckFailed(string what);

    /// @dev Runtime sizes measured on the live deployment. A mismatch means the
    /// manifest address does not hold this build.
    uint256 internal constant VAULT_RUNTIME = 8_646;
    uint256 internal constant STRATEGY_RUNTIME = 3_090;
    uint256 internal constant HOOK_RUNTIME = 3_534;
    uint256 internal constant SEQUENCER_RUNTIME = 479;
    uint256 internal constant GUARDIAN_MODULE_RUNTIME = 7_532;
    uint256 internal constant GUARD_RUNTIME = 4_657;
    uint256 internal constant REPORTER_RUNTIME = 2_732;
    uint256 internal constant ROLE_MANAGER_RUNTIME = 5_487;
    uint256 internal constant TIMELOCK_RUNTIME = 6_778;

    struct Manifest {
        address usdc;
        address aavePool;
        address aUsdc;
        address usdcUsdFeed;
        address vault;
        address strategy;
        address hook;
        address sequencerBypass;
        address guardian;
        address guardianModule;
        address allocator;
        address allocatorGuard;
        address reporter;
        address roleManager;
        address timelock48;
        address timelock72;
    }

    function run() external {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            revert BroadcastDisabled();
        }
        uint256 chainId = vm.getChainId();
        if (chainId == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (chainId != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (vm.getChainId() != TestnetConstants.CHAIN_ID) revert MainnetBlocked();

        _check();
        _log();
        console2.log("verification ok");
    }

    /// @notice Reverts unless the manifest addresses match the live wiring.
    function check() external view {
        _check();
    }

    function _check() internal view {
        Manifest memory m = manifest();
        string memory json = vm.readFile("./deployments/base-sepolia.json");
        if (json.readUint(".chainId") != TestnetConstants.CHAIN_ID) revert CheckFailed("manifest chain");
        if (!json.readBool(".broadcast")) revert CheckFailed("manifest broadcast");
        if (block.chainid != TestnetConstants.CHAIN_ID) revert CheckFailed("chain");

        _runtime(m.vault, VAULT_RUNTIME, "vault code");
        _runtime(m.strategy, STRATEGY_RUNTIME, "strategy code");
        _runtime(m.hook, HOOK_RUNTIME, "hook code");
        _runtime(m.sequencerBypass, SEQUENCER_RUNTIME, "sequencer code");
        _runtime(m.guardianModule, GUARDIAN_MODULE_RUNTIME, "guardian module code");
        _runtime(m.allocatorGuard, GUARD_RUNTIME, "allocator guard code");
        _runtime(m.reporter, REPORTER_RUNTIME, "reporter code");
        _runtime(m.roleManager, ROLE_MANAGER_RUNTIME, "role manager code");
        _runtime(m.timelock48, TIMELOCK_RUNTIME, "timelock48 code");
        _runtime(m.timelock72, TIMELOCK_RUNTIME, "timelock72 code");
        _hasCode(m.usdc, "usdc code");
        _hasCode(m.aavePool, "aave pool code");
        _hasCode(m.aUsdc, "aToken code");
        _hasCode(m.usdcUsdFeed, "feed code");
        _noCode(m.guardian, "guardian is an EOA");
        _noCode(m.allocator, "allocator is an EOA");
        if (BaseConstants.SEQUENCER_FEED.code.length != 0) revert CheckFailed("mainnet sequencer feed has code");

        TestnetVault vault = TestnetVault(m.vault);
        if (vault.asset() != m.usdc) revert CheckFailed("vault asset");
        if (vault.strategy() != m.strategy) revert CheckFailed("vault strategy");
        if (vault.deposit_hook() != m.hook) revert CheckFailed("vault hook");
        if (vault.role_manager() != m.roleManager) revert CheckFailed("vault role manager");
        if (vault.future_role_manager() != address(0)) revert CheckFailed("future role manager");
        if (vault.factory() != _factoryMarker()) revert CheckFailed("factory marker");
        if (vault.shutdown()) revert CheckFailed("vault shutdown");
        if (vault.balanceOf(BaseConstants.BURN) < TestnetConstants.SEED) revert CheckFailed("burned seed");
        if (keccak256(bytes(vault.apiVersion())) != keccak256("testnet-mock")) revert CheckFailed("api");

        if (vault.roles(m.timelock48) != VaultRoles.TL48_ROLES) revert CheckFailed("tl48 roles");
        if (vault.roles(m.timelock72) != VaultRoles.TL72_ROLES) revert CheckFailed("tl72 roles");
        if (vault.roles(m.allocatorGuard) != VaultRoles.ALLOCATOR_ROLES) revert CheckFailed("allocator roles");
        if (vault.roles(m.reporter) != VaultRoles.REPORTER_ROLES) revert CheckFailed("reporter roles");
        if (vault.roles(m.guardianModule) != VaultRoles.GUARDIAN_ROLES) revert CheckFailed("guardian roles");

        OracleDepositHook hook = OracleDepositHook(m.hook);
        if (!hook.TESTNET_PROFILE()) revert CheckFailed("testnet profile");
        if (address(hook.priceFeed()) != m.usdcUsdFeed) revert CheckFailed("price feed");
        if (address(hook.sequencerFeed()) != m.sequencerBypass) revert CheckFailed("sequencer feed");
        if (hook.VAULT() != m.vault) revert CheckFailed("hook vault");
        if (hook.GUARDIAN_MODULE() != m.guardianModule) revert CheckFailed("hook guardian");
        if (hook.TIMELOCK() != m.timelock48) revert CheckFailed("hook timelock");
        if (hook.cap() != TestnetConstants.DEPOSIT_CAP) revert CheckFailed("deposit cap");
        if (!hook.launchUnpaused()) revert CheckFailed("deposits paused at launch");
        if (!TestnetSequencerBypass(m.sequencerBypass).isTestnetSequencerBypass()) revert CheckFailed("sequencer bypass");

        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(m.strategy);
        if (strategy.vault() != m.vault) revert CheckFailed("strategy vault");
        if (address(strategy.asset()) != m.usdc) revert CheckFailed("strategy asset");
        if (address(strategy.pool()) != m.aavePool) revert CheckFailed("strategy pool");
        if (address(strategy.aToken()) != m.aUsdc) revert CheckFailed("strategy aToken");

        GuardianModule gm = GuardianModule(m.guardianModule);
        if (gm.guardian() != m.guardian) revert CheckFailed("guardian");
        if (gm.VAULT() != m.vault) revert CheckFailed("guardian vault");
        if (gm.hook() != m.hook) revert CheckFailed("guardian hook");
        if (!gm.closed() || !gm.hookSet()) revert CheckFailed("guardian module seal");
        if (!gm.testnetMode() || gm.enforceSafeThreshold()) revert CheckFailed("guardian mode");
        if (gm.TIMELOCK_48() != m.timelock48 || gm.TIMELOCK_72() != m.timelock72) revert CheckFailed("guardian timelocks");

        VeriYieldRoleManager rm = VeriYieldRoleManager(m.roleManager);
        if (rm.DEPLOYER() != gm.DEPLOYER()) revert CheckFailed("deployer mismatch");
        if (rm.OWNER() != m.timelock72) revert CheckFailed("role manager owner");
        if (rm.vault() != m.vault) revert CheckFailed("role manager vault");
        if (!rm.closed() || !rm.accepted() || !rm.launchRolesSet()) revert CheckFailed("role manager seal");
        address deployer = gm.DEPLOYER();
        if (vault.roles(deployer) != 0) revert CheckFailed("deployer vault role");
        if (vault.roles(m.guardian) != 0 || vault.roles(m.allocator) != 0) revert CheckFailed("actor vault role");
        if (deployer == m.guardian || deployer == m.allocator || m.guardian == m.allocator) {
            revert CheckFailed("actors not distinct");
        }

        AllocatorGuard guard = AllocatorGuard(m.allocatorGuard);
        if (guard.VAULT() != m.vault) revert CheckFailed("guard vault");
        if (!guard.allocators(m.allocator)) revert CheckFailed("allocator");
        if (guard.epochMoveBps() != BaseConstants.EPOCH_MOVE_BPS) revert CheckFailed("epoch bps");
        if (guard.cooldown() != BaseConstants.COOLDOWN) revert CheckFailed("cooldown");
        // Live v1 idle floor is 0 after the 31 Dec 2026 setParams (block 79,191,424).
        // Fork tests still pin block 66,747,767, where the floor was 2000.
        uint256 expectedIdle = block.number >= 79_191_424 ? 0 : 2_000;
        if (guard.minIdleBps() != expectedIdle) revert CheckFailed("idle floor");
        if (Reporter(m.reporter).VAULT() != m.vault) revert CheckFailed("reporter vault");

        _timelock(m.timelock48, deployer, m.guardianModule, gm.OWNER_SAFE());
        _timelock(m.timelock72, deployer, m.guardianModule, gm.OWNER_SAFE());
        _feed(m.usdcUsdFeed);
        if (vault.maxDeposit(address(1)) == 0) revert CheckFailed("maxDeposit");
    }

    function manifest() public view returns (Manifest memory m) {
        string memory json = vm.readFile("./deployments/base-sepolia.json");
        m.usdc = json.readAddress(".usdc");
        m.aavePool = json.readAddress(".aavePool");
        m.aUsdc = json.readAddress(".aUsdc");
        m.usdcUsdFeed = json.readAddress(".usdcUsdFeed");
        m.vault = json.readAddress(".vault");
        m.strategy = json.readAddress(".strategy");
        m.hook = json.readAddress(".hook");
        m.sequencerBypass = json.readAddress(".sequencerBypass");
        m.guardian = json.readAddress(".guardian");
        m.guardianModule = json.readAddress(".guardianModule");
        m.allocator = json.readAddress(".allocator");
        m.allocatorGuard = json.readAddress(".allocatorGuard");
        m.reporter = json.readAddress(".reporter");
        m.roleManager = json.readAddress(".roleManager");
        m.timelock48 = json.readAddress(".timelock48");
        m.timelock72 = json.readAddress(".timelock72");
    }

    function _log() internal view {
        Manifest memory m = manifest();
        TestnetVault vault = TestnetVault(m.vault);
        GuardianModule gm = GuardianModule(m.guardianModule);
        (uint80 roundId, int256 answer,, uint256 updatedAt, uint80 answeredInRound) =
            IAggregatorV3(m.usdcUsdFeed).latestRoundData();
        uint256 age = block.timestamp - updatedAt;
        console2.log("block", block.number);
        console2.log("timestamp", block.timestamp);
        console2.log("chain", block.chainid);
        console2.log("vault", m.vault);
        console2.log("strategy", m.strategy);
        console2.log("hook", m.hook);
        console2.log("asset", vault.asset());
        console2.log("vaultCode", m.vault.code.length);
        console2.log("burnedSeed", vault.balanceOf(BaseConstants.BURN));
        console2.log("totalAssets", vault.totalAssets());
        console2.log("idle", vault.totalIdle());
        console2.log("debt", vault.totalDebt());
        console2.log("maxDeposit", vault.maxDeposit(address(1)));
        console2.log("timelock48", VeriYieldTimelock(payable(m.timelock48)).getMinDelay());
        console2.log("timelock72", VeriYieldTimelock(payable(m.timelock72)).getMinDelay());
        console2.log("deployer", gm.DEPLOYER());
        console2.log("owner", gm.OWNER_SAFE());
        console2.log("deployerVaultRoles", vault.roles(gm.DEPLOYER()));
        console2.log("feedRound", roundId);
        console2.log("feedAnswer", uint256(answer));
        console2.log("feedUpdatedAt", updatedAt);
        console2.log("feedAnsweredInRound", answeredInRound);
        console2.log("feedAge", age);
        console2.log("feedLimit", BaseConstants.STALENESS);
    }

    function _timelock(address timelock, address deployer, address guardianModule, address owner) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        if (tl.getMinDelay() != TestnetConstants.DELAY) revert CheckFailed("timelock delay");
        if (VeriYieldTimelock(payable(timelock)).floor() != TestnetConstants.DELAY) revert CheckFailed("timelock floor");
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), deployer)) revert CheckFailed("deployer admin");
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), owner)) revert CheckFailed("owner admin");
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), address(0))) revert CheckFailed("open admin");
        if (!tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), timelock)) revert CheckFailed("self admin");
        if (!tl.hasRole(tl.PROPOSER_ROLE(), owner)) revert CheckFailed("owner proposer");
        if (!tl.hasRole(tl.EXECUTOR_ROLE(), owner)) revert CheckFailed("owner executor");
        if (!tl.hasRole(tl.CANCELLER_ROLE(), guardianModule)) revert CheckFailed("guardian canceller");
        if (tl.hasRole(tl.PROPOSER_ROLE(), guardianModule)) revert CheckFailed("guardian proposer");
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert CheckFailed("open executor");
    }

    function _feed(address feed) internal view {
        (uint80 roundId, int256 answer,, uint256 updatedAt, uint80 answeredInRound) =
            IAggregatorV3(feed).latestRoundData();
        if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) revert CheckFailed("feed round");
        if (block.timestamp - updatedAt > BaseConstants.STALENESS) revert CheckFailed("feed stale");
        if (answeredInRound < roundId) revert CheckFailed("feed round id");
        uint256 price = uint256(answer);
        if (price < BaseConstants.DEPEG_MIN || price > BaseConstants.DEPEG_MAX) revert CheckFailed("feed price");
        (bool ok, bytes memory data) = feed.staticcall(abi.encodeWithSignature("description()"));
        if (!ok || keccak256(bytes(abi.decode(data, (string)))) != keccak256(bytes("USDC / USD"))) {
            revert CheckFailed("feed description");
        }
        (ok, data) = feed.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || abi.decode(data, (uint8)) != 8) revert CheckFailed("feed decimals");
    }

    function _factoryMarker() internal pure returns (address) {
        return address(uint160(uint256(keccak256("veriyield.testnet.vault.factory"))));
    }

    function _runtime(address who, uint256 size, string memory what) internal view {
        if (who.code.length != size) revert CheckFailed(what);
    }

    function _hasCode(address who, string memory what) internal view {
        if (who.code.length == 0) revert CheckFailed(what);
    }

    function _noCode(address who, string memory what) internal view {
        if (who.code.length != 0) revert CheckFailed(what);
    }
}
