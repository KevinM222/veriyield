// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

interface ISafeSetup {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;

    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function nonce() external view returns (uint256);

    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 nonce_
    ) external view returns (bytes32);

    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory signatures
    ) external payable returns (bool success);
}

interface ISafeProxyFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

/// @dev Used only when the canonical Safe factory has no code on the fork.
/// Threshold is 2. One 65-byte signature reverts. Two signatures call `to`.
contract RehearsalThresholdSafe {
    function getThreshold() external pure returns (uint256) {
        return 2;
    }

    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8,
        uint256,
        uint256,
        uint256,
        address,
        address payable,
        bytes memory signatures
    ) external payable returns (bool) {
        if (signatures.length < 130) revert("GS020");
        (bool ok, bytes memory ret) = to.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return true;
    }
}

/// @notice Fork-only rehearsal of deploying a replacement `GuardianModule` whose
/// `OWNER_SAFE` is a Safe with threshold 2, then building the timelock batch
/// that would grant that module the live module's vault roles and clear the
/// old ones.
///
/// Nothing is broadcast. No private key is read or logged. The owner keys used
/// to sign the rehearsal Safe are derived inside this contract from public
/// labels and are not printed.
///
/// The replacement is constructed with the mainnet profile (`testnetMode` false,
/// `enforceSafeThreshold` true) so `enableTwoKeyShutdown` reads
/// `OWNER_SAFE.getThreshold()` and reverts below 2. The live module stays the
/// testnet profile. Nothing in this file changes its code or its storage,
/// except the fork-only `shutdownVault` at the end of the default path.
///
/// `VeriYieldRoleManager` pins `GUARDIAN_MODULE`. `setRole` of the guardian
/// bits onto any other account reverts `ForbiddenRole(EMERGENCY_MANAGER)`, and
/// clearing those bits on the pinned module reverts the same way. The hook,
/// the allocator guard, and the strategy `emergencyAdmin` are also immutable
/// and still name the live module. This script does not change those contracts.
/// It schedules the batch the timelock would send, warps the 60 second delay,
/// and records the revert. The canceller-role calldata is printed and not sent:
/// revoking it while emergency power stays on the old module would drop cancel
/// and leave shutdown.
contract RedeployGuardianModule is Script {
    using SafeERC20 for IERC20;

    address public constant MODULE = 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD;
    address public constant VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;
    address public constant HOOK = 0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7;
    address public constant GUARD = 0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE;
    address public constant ROLE_MANAGER = 0x8D81219A877117A613F2Ce6aF68EF843cF1de325;
    address public constant TL48 = 0xf0039755b96FC96351C2C8e6637d0De0958fFeCa;
    address public constant TL72 = 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2;
    address public constant STRATEGY = 0xF601913951B09889067BaDC2ebD582ec9366db46;
    address public constant REPORTER = 0x0d0eED81Ade020A29eB483D660D73162F5bA550f;

    /// @dev Temporary SEC. Live `OWNER_SAFE`. Proposer and executor on both timelocks.
    address public constant SEC = 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2;
    address public constant CL = 0x76360B6e54132e35F009BA5C9467221093b33f75;
    /// @dev v2 deployer. Also the holder of the migrated v2 shares. `setHook` on
    /// the replacement is pranked from this address. Not a Safe signer.
    address public constant DEPLOYER = 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5;
    address public constant GUARDIAN = 0xb1d573Af3cD813530858E675a977DC9D29E51d89;

    address public constant V1_MODULE = 0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C;
    address public constant V1_VAULT = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;

    /// @dev Canonical Safe v1.4.1 L2 singleton, proxy factory, and fallback handler.
    /// Present on Base Sepolia. The factory path is used when both have code.
    address public constant SAFE_SINGLETON = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address public constant SAFE_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address public constant SAFE_FALLBACK = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;

    uint256 public constant ROUND_TRIP = 1e6;

    bytes32 public constant ROLE_SALT = keccak256("veriyield.redeploy.guardian.roles.tl72");
    bytes32 public constant CANCELLER_SALT_48 = keccak256("veriyield.redeploy.guardian.canceller.tl48");
    bytes32 public constant CANCELLER_SALT_72 = keccak256("veriyield.redeploy.guardian.canceller.tl72");

    address public ownerSafe;
    address public safeOwnerA;
    address public safeOwnerB;
    address public replacement;
    address public guardianUsed;
    address public scheduleFrom;
    address public executeFrom;
    address public depositor;
    uint256 public forkBlock;
    uint256 public safeThreshold;
    bool public usedRealSafe;
    bool public suppliedOwner;
    bool public safeExecsRan;

    bool public roleGrantBlocked;
    bool public roleRevokeBlocked;
    bool public roleBatchBlocked;
    bool public cancellerNotSent;
    bool public roundTripBefore;
    bool public newShutdownBlocked;
    bool public hookRejectsReplacement;
    bool public twoKeyFromSafe;
    bool public shutdownAloneBlockedAfterSwitch;
    bool public eoaConfirmBlocked;
    bool public singleSigBlocked;
    bool public safeConfirmBlocked;
    bool public directSafeConfirmBlocked;
    bool public roundTripAfter;
    bool public oldModuleShutVault;
    bool public withdrawAfterShutdown;
    bool public depositClosedAfterShutdown;
    bool public v1Untouched;
    uint256 public roleRevertBits;
    uint256 public holderWithdrawn;
    bytes32 public roleOpId;

    bytes public grantCalldata;
    bytes public revokeCalldata;
    bytes public roleScheduleCalldata;
    bytes public roleExecuteCalldata;
    bytes public canceller48Schedule;
    bytes public canceller48Execute;
    bytes public canceller72Schedule;
    bytes public canceller72Execute;

    bool internal v1TwoKeyAtStart;
    bool internal v1VaultShutAtStart;
    uint256 internal keyA;
    uint256 internal keyB;

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error NoCode(address who);
    error ZeroOwner();
    error TempOwner(address owner);
    error OwnerIsGuardian(address owner);
    error NotASafe(address owner);
    error SafeThreshold(uint256 threshold);
    error WrongOwner(address owner);
    error WrongGuardian(address guardian);
    error WrongVault(address vault);
    error WrongModule(address module);
    error UnexpectedProfile();
    error VaultAlreadyShut();
    error UnexpectedRoles(uint256 bits);
    error NotProposer(address who);
    error UnexpectedDelay(uint256 delay);
    error OpenExecutor();
    error RoleTransferSucceeded();
    error UnexpectedRevert(bytes4 sel);
    error CancellerWasSent();
    error SafeExecFailed();
    error RoundTripChanged();
    error DepositsClosed();
    error MintFailed();
    error OldModuleDidNotShut();
    error WithdrawFailed(uint256 got);
    error DepositStillOpen();
    error V1WasTouched();
    error ReplacementUnset();

    function run() external {
        _run(_broadcasting());
    }

    /// @notice {run} with an explicit broadcast bit. `true` always reverts.
    /// There is no send path and no key is read.
    function runAs(bool broadcasting) external {
        _run(broadcasting);
    }

    /// @notice Reject a zero owner, the temporary SEC address, the guardian,
    /// an account with no code, and a Safe whose `getThreshold()` is below 2.
    function requireSafeOwner(address owner, address guardian_) public view {
        if (owner == address(0)) revert ZeroOwner();
        if (owner == SEC || owner == MODULE) revert TempOwner(owner);
        if (owner == guardian_ || owner == GUARDIAN) revert OwnerIsGuardian(owner);
        if (owner.code.length == 0) revert NotASafe(owner);
        (bool ok, bytes memory data) = owner.staticcall(abi.encodeWithSignature("getThreshold()"));
        uint256 threshold = ok && data.length >= 32 ? abi.decode(data, (uint256)) : 0;
        if (threshold < 2) revert SafeThreshold(threshold);
    }

    /// @notice The two role-manager calls the timelock batch would make.
    /// Grant the guardian mask to `module_`, then clear the live module.
    function roleCalls(address module_) public pure returns (bytes memory grant, bytes memory revoke) {
        grant = abi.encodeCall(VeriYieldRoleManager.setRole, (module_, VaultRoles.GUARDIAN_ROLES));
        revoke = abi.encodeCall(VeriYieldRoleManager.setRole, (MODULE, 0));
    }

    function _run(bool broadcasting) internal {
        if (broadcasting) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);

        _identity();
        _loadActors();
        _deployReplacement();
        _roleBatch();
        _printCanceller();
        _roundTrip(true);
        if (!suppliedOwner) {
            _exerciseReplacement();
            _roundTrip(false);
            _oldModuleStillShuts();
        } else {
            console2.log("Safe exec skipped; OWNER_SAFE was supplied and this script does not sign for it");
        }
        _closingChecks();
        _logSummary();
    }

    function _identity() internal {
        if (MODULE.code.length == 0 || VAULT.code.length == 0 || ROLE_MANAGER.code.length == 0) revert NoCode(MODULE);
        if (HOOK.code.length == 0 || GUARD.code.length == 0 || TL48.code.length == 0 || TL72.code.length == 0) {
            revert NoCode(HOOK);
        }
        GuardianModule live = GuardianModule(MODULE);
        if (live.OWNER_SAFE() != SEC) revert WrongOwner(live.OWNER_SAFE());
        if (live.guardian() != GUARDIAN) revert WrongGuardian(live.guardian());
        if (live.VAULT() != VAULT) revert WrongVault(live.VAULT());
        if (live.TIMELOCK_48() != TL48 || live.TIMELOCK_72() != TL72) revert WrongVault(live.TIMELOCK_72());
        if (live.DEPLOYER() != DEPLOYER) revert WrongOwner(live.DEPLOYER());
        if (!live.testnetMode() || live.enforceSafeThreshold() || !live.closed()) revert UnexpectedProfile();
        if (live.twoKeyShutdown()) revert UnexpectedProfile();
        OracleDepositHook hook = OracleDepositHook(HOOK);
        if (hook.VAULT() != VAULT || hook.GUARDIAN_MODULE() != MODULE || hook.TIMELOCK() != TL48) {
            revert WrongModule(hook.GUARDIAN_MODULE());
        }
        AllocatorGuard guard = AllocatorGuard(GUARD);
        if (guard.VAULT() != VAULT || guard.GUARDIAN_MODULE() != MODULE || guard.TIMELOCK() != TL72) {
            revert WrongModule(guard.GUARDIAN_MODULE());
        }
        VeriYieldRoleManager manager = VeriYieldRoleManager(ROLE_MANAGER);
        if (manager.OWNER() != TL72) revert WrongOwner(manager.OWNER());
        if (manager.GUARDIAN_MODULE() != MODULE) revert WrongModule(manager.GUARDIAN_MODULE());
        if (manager.vault() != VAULT) revert WrongVault(manager.vault());
        if (manager.ALLOCATOR_GUARD() != GUARD) revert WrongModule(manager.ALLOCATOR_GUARD());
        TestnetVault vault = TestnetVault(VAULT);
        if (vault.role_manager() != ROLE_MANAGER) revert WrongVault(vault.role_manager());
        if (vault.roles(MODULE) != VaultRoles.GUARDIAN_ROLES) revert UnexpectedRoles(vault.roles(MODULE));
        if (vault.isShutdown()) revert VaultAlreadyShut();
        if (TestnetDirectAaveStrategy(STRATEGY).emergencyAdmin() != MODULE) revert WrongModule(STRATEGY);
        TimelockController tl48 = TimelockController(payable(TL48));
        TimelockController tl72 = TimelockController(payable(TL72));
        if (tl48.getMinDelay() != TestnetConstants.DELAY || tl72.getMinDelay() != TestnetConstants.DELAY) {
            revert UnexpectedDelay(tl48.getMinDelay());
        }
        if (tl48.hasRole(tl48.EXECUTOR_ROLE(), address(0)) || tl72.hasRole(tl72.EXECUTOR_ROLE(), address(0))) {
            revert OpenExecutor();
        }
        v1TwoKeyAtStart = GuardianModule(V1_MODULE).twoKeyShutdown();
        v1VaultShutAtStart = TestnetVault(V1_VAULT).isShutdown();
        forkBlock = block.number;
        console2.log("block", forkBlock);
        console2.log("chain", block.chainid);
        console2.log("live module", MODULE);
        console2.log("live OWNER_SAFE", live.OWNER_SAFE());
        console2.log("live OWNER_SAFE code size", SEC.code.length);
        console2.log("live twoKeyShutdown", live.twoKeyShutdown());
        console2.log("vault roles", vault.roles(MODULE));
    }

    function _loadActors() internal {
        scheduleFrom = vm.envOr("SCHEDULE_FROM", address(0));
        if (scheduleFrom == address(0)) scheduleFrom = SEC;
        executeFrom = vm.envOr("EXECUTE_FROM", address(0));
        if (executeFrom == address(0)) executeFrom = CL;
        _requireProposer(TL48, scheduleFrom);
        _requireProposer(TL72, scheduleFrom);
        _requireExecutor(TL48, executeFrom);
        _requireExecutor(TL72, executeFrom);

        guardianUsed = vm.envOr("NEW_GUARDIAN", address(0));
        if (guardianUsed == address(0)) guardianUsed = GUARDIAN;

        address supplied = vm.envOr("OWNER_SAFE", address(0));
        if (supplied != address(0)) {
            requireSafeOwner(supplied, guardianUsed);
            ownerSafe = supplied;
            suppliedOwner = true;
            safeThreshold = _threshold(supplied);
            console2.log("OWNER_SAFE supplied", ownerSafe);
        } else {
            _deploySafe();
        }
        if (guardianUsed == ownerSafe) revert OwnerIsGuardian(guardianUsed);
        console2.log("schedule from", scheduleFrom);
        console2.log("execute from", executeFrom);
        console2.log("guardian on replacement", guardianUsed);
        console2.log("rotation from PR 115 is not on this fork; scheduling as today's proposer");
    }

    function _deploySafe() internal {
        keyA = uint256(keccak256("veriyield.guardian-redeploy.safe-owner.1"));
        keyB = uint256(keccak256("veriyield.guardian-redeploy.safe-owner.2"));
        // Keep the derived scalars inside the secp256k1 order. They are not logged.
        keyA = (keyA % (SECP256K1_ORDER - 1)) + 1;
        keyB = (keyB % (SECP256K1_ORDER - 1)) + 1;
        safeOwnerA = vm.addr(keyA);
        safeOwnerB = vm.addr(keyB);
        if (safeOwnerA > safeOwnerB) {
            (safeOwnerA, safeOwnerB) = (safeOwnerB, safeOwnerA);
            (keyA, keyB) = (keyB, keyA);
        }
        if (SAFE_FACTORY.code.length == 0 || SAFE_SINGLETON.code.length == 0) {
            console2.log("Safe factory missing; using threshold-2 mock");
            ownerSafe = address(new RehearsalThresholdSafe());
            usedRealSafe = false;
        } else {
            address[] memory owners = new address[](2);
            owners[0] = safeOwnerA;
            owners[1] = safeOwnerB;
            bytes memory init = abi.encodeCall(
                ISafeSetup.setup,
                (owners, 2, address(0), bytes(""), SAFE_FALLBACK, address(0), uint256(0), payable(address(0)))
            );
            uint256 salt = uint256(keccak256("veriyield.guardian-redeploy.safe"));
            ownerSafe = ISafeProxyFactory(SAFE_FACTORY).createProxyWithNonce(SAFE_SINGLETON, init, salt);
            usedRealSafe = true;
            address[] memory liveOwners = ISafeSetup(ownerSafe).getOwners();
            if (liveOwners.length != 2) revert SafeThreshold(liveOwners.length);
        }
        safeThreshold = _threshold(ownerSafe);
        if (safeThreshold < 2) revert SafeThreshold(safeThreshold);
        requireSafeOwner(ownerSafe, guardianUsed);
        console2.log("safe", ownerSafe);
        console2.log("safe threshold", safeThreshold);
        console2.log("safe owner A", safeOwnerA);
        console2.log("safe owner B", safeOwnerB);
        console2.log("used real Safe", usedRealSafe);
        console2.log("safe code size", ownerSafe.code.length);
    }

    function _deployReplacement() internal {
        // Mainnet profile: the module itself rejects an owner whose threshold is below 2.
        replacement = address(
            new GuardianModule(ownerSafe, guardianUsed, VAULT, TL48, TL72, DEPLOYER, false, true)
        );
        GuardianModule module = GuardianModule(replacement);
        if (module.OWNER_SAFE() != ownerSafe) revert WrongOwner(module.OWNER_SAFE());
        if (module.guardian() != guardianUsed) revert WrongGuardian(module.guardian());
        if (module.VAULT() != VAULT || module.TIMELOCK_72() != TL72) revert WrongVault(module.VAULT());
        if (module.testnetMode() || !module.enforceSafeThreshold() || !module.requiresLooseningConfirm()) {
            revert UnexpectedProfile();
        }
        vm.startPrank(DEPLOYER);
        module.setHook(HOOK);
        module.close();
        vm.stopPrank();
        if (!module.closed() || module.hook() != HOOK) revert UnexpectedProfile();
        if (module.twoKeyShutdown()) revert UnexpectedProfile();
        console2.log("replacement", replacement);
        console2.log("replacement OWNER_SAFE", module.OWNER_SAFE());
        console2.log("replacement closed", module.closed());
        (grantCalldata, revokeCalldata) = roleCalls(replacement);
        console2.log("role grant to", ROLE_MANAGER);
        console2.logBytes(grantCalldata);
        console2.log("role revoke to", ROLE_MANAGER);
        console2.logBytes(revokeCalldata);
    }

    function _roleBatch() internal {
        if (replacement == address(0)) revert ReplacementUnset();
        _requireRoleRevert(grantCalldata);
        roleGrantBlocked = true;
        _requireRoleRevert(revokeCalldata);
        roleRevokeBlocked = true;
        console2.log("direct setRole reverts ForbiddenRole");
        console2.log("role revert bits", roleRevertBits);
        console2.log("contract change required");

        address[] memory targets = new address[](2);
        targets[0] = ROLE_MANAGER;
        targets[1] = ROLE_MANAGER;
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = grantCalldata;
        payloads[1] = revokeCalldata;

        TimelockController tl = TimelockController(payable(TL72));
        uint256 delay = tl.getMinDelay();
        if (delay != TestnetConstants.DELAY) revert UnexpectedDelay(delay);
        roleOpId = tl.hashOperationBatch(targets, values, payloads, bytes32(0), ROLE_SALT);
        if (tl.isOperation(roleOpId)) revert UnexpectedRevert(bytes4(roleOpId));

        roleScheduleCalldata = abi.encodeCall(
            TimelockController.scheduleBatch, (targets, values, payloads, bytes32(0), ROLE_SALT, delay)
        );
        roleExecuteCalldata =
            abi.encodeCall(TimelockController.executeBatch, (targets, values, payloads, bytes32(0), ROLE_SALT));
        console2.log("--- role batch calldata (not a live transaction) ---");
        console2.log("schedule from", scheduleFrom);
        console2.log("schedule to", TL72);
        console2.logBytes(roleScheduleCalldata);
        console2.log("execute from", executeFrom);
        console2.log("execute to", TL72);
        console2.logBytes(roleExecuteCalldata);
        console2.log("role op");
        console2.logBytes32(roleOpId);
        console2.log("delay seconds", delay);

        vm.prank(scheduleFrom);
        (bool scheduled, bytes memory scheduleRet) = TL72.call(roleScheduleCalldata);
        if (!scheduled) revert UnexpectedRevert(_selector(scheduleRet));
        uint256 readyAt = tl.getTimestamp(roleOpId);
        console2.log("readyAt", readyAt);
        if (readyAt > 1 && block.timestamp < readyAt) vm.warp(readyAt);

        vm.prank(executeFrom);
        (bool executed, bytes memory execRet) = TL72.call(roleExecuteCalldata);
        if (executed) revert RoleTransferSucceeded();
        bytes4 sel = _selector(execRet);
        if (sel != VeriYieldRoleManager.ForbiddenRole.selector) revert UnexpectedRevert(sel);
        uint256 bits = _decodeBits(execRet);
        if (bits != VaultRoles.EMERGENCY_MANAGER) revert UnexpectedRevert(sel);
        roleBatchBlocked = true;
        if (tl.isOperationDone(roleOpId)) revert RoleTransferSucceeded();
        if (TestnetVault(VAULT).roles(MODULE) != VaultRoles.GUARDIAN_ROLES) revert UnexpectedRoles(0);
        if (TestnetVault(VAULT).roles(replacement) != 0) revert UnexpectedRoles(TestnetVault(VAULT).roles(replacement));
        console2.log("role transfer blocked");
        console2.log("timelock execute reverted ForbiddenRole");
        console2.log("old module roles", TestnetVault(VAULT).roles(MODULE));
        console2.log("replacement roles", TestnetVault(VAULT).roles(replacement));
    }

    function _printCanceller() internal {
        bytes memory grant48 = abi.encodeCall(
            IAccessControl.grantRole, (TimelockController(payable(TL48)).CANCELLER_ROLE(), replacement)
        );
        bytes memory revoke48 = abi.encodeCall(
            IAccessControl.revokeRole, (TimelockController(payable(TL48)).CANCELLER_ROLE(), MODULE)
        );
        bytes memory grant72 = abi.encodeCall(
            IAccessControl.grantRole, (TimelockController(payable(TL72)).CANCELLER_ROLE(), replacement)
        );
        bytes memory revoke72 = abi.encodeCall(
            IAccessControl.revokeRole, (TimelockController(payable(TL72)).CANCELLER_ROLE(), MODULE)
        );
        (canceller48Schedule, canceller48Execute) = _cancellerOuter(TL48, CANCELLER_SALT_48, grant48, revoke48);
        (canceller72Schedule, canceller72Execute) = _cancellerOuter(TL72, CANCELLER_SALT_72, grant72, revoke72);
        console2.log("--- canceller calldata (printed only, not sent) ---");
        console2.log("canceller schedule tl48");
        console2.logBytes(canceller48Schedule);
        console2.log("canceller execute tl48");
        console2.logBytes(canceller48Execute);
        console2.log("canceller schedule tl72");
        console2.logBytes(canceller72Schedule);
        console2.log("canceller execute tl72");
        console2.logBytes(canceller72Execute);
        if (_cancellerScheduled(TL48, CANCELLER_SALT_48, grant48, revoke48)) revert CancellerWasSent();
        if (_cancellerScheduled(TL72, CANCELLER_SALT_72, grant72, revoke72)) revert CancellerWasSent();
        if (!TimelockController(payable(TL48)).hasRole(TimelockController(payable(TL48)).CANCELLER_ROLE(), MODULE)) {
            revert CancellerWasSent();
        }
        if (!TimelockController(payable(TL72)).hasRole(TimelockController(payable(TL72)).CANCELLER_ROLE(), MODULE)) {
            revert CancellerWasSent();
        }
        cancellerNotSent = true;
        console2.log("canceller batch not sent");
        console2.log("old module keeps CANCELLER_ROLE");
    }

    function _exerciseReplacement() internal {
        GuardianModule module = GuardianModule(replacement);
        vm.prank(guardianUsed);
        (bool paused, bytes memory pauseRet) = replacement.call(abi.encodeCall(GuardianModule.pauseDeposits, ()));
        if (paused) revert SafeExecFailed();
        if (_selector(pauseRet) != OracleDepositHook.NotGuardian.selector) revert UnexpectedRevert(_selector(pauseRet));
        hookRejectsReplacement = true;
        console2.log("replacement pauseDeposits reverts NotGuardian on the live hook");

        vm.prank(guardianUsed);
        (bool shut, bytes memory shutRet) = replacement.call(abi.encodeCall(GuardianModule.shutdownVault, ()));
        if (shut) revert OldModuleDidNotShut();
        if (_selector(shutRet) != TestnetVault.NotAllowed.selector) revert UnexpectedRevert(_selector(shutRet));
        if (TestnetVault(VAULT).isShutdown()) revert VaultAlreadyShut();
        newShutdownBlocked = true;
        console2.log("replacement shutdownVault reverts NotAllowed");

        bytes memory enableData = abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ());
        uint256[] memory both = _bothKeys();
        _exec(ownerSafe, replacement, enableData, both, true);
        if (!module.twoKeyShutdown() || module.twoKeyEnabledAt() == 0) revert SafeExecFailed();
        twoKeyFromSafe = true;
        safeExecsRan = true;
        console2.log("enableTwoKeyShutdown by safe", ownerSafe);
        console2.log("twoKeyEnabledAt", module.twoKeyEnabledAt());

        vm.prank(safeOwnerA);
        (bool eoaEnable, bytes memory eoaEnableRet) =
            replacement.call(abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ()));
        if (eoaEnable) revert SafeExecFailed();
        if (_selector(eoaEnableRet) != GuardianModule.NotOwner.selector) revert UnexpectedRevert(_selector(eoaEnableRet));

        vm.prank(guardianUsed);
        (bool alone, bytes memory aloneRet) = replacement.call(abi.encodeCall(GuardianModule.shutdownVault, ()));
        if (alone) revert SafeExecFailed();
        if (_selector(aloneRet) != GuardianModule.TwoKeyOn.selector) revert UnexpectedRevert(_selector(aloneRet));
        if (TestnetVault(VAULT).isShutdown()) revert VaultAlreadyShut();
        shutdownAloneBlockedAfterSwitch = true;
        console2.log("replacement shutdownVault reverts TwoKeyOn");

        vm.prank(guardianUsed);
        module.proposeShutdown();
        console2.log("proposal expiry", module.shutdownProposalExpiry());

        vm.prank(safeOwnerA);
        (bool eoaConfirm, bytes memory eoaRet) = replacement.call(abi.encodeCall(GuardianModule.confirmShutdown, ()));
        if (eoaConfirm) revert SafeExecFailed();
        if (_selector(eoaRet) != GuardianModule.NotOwner.selector) revert UnexpectedRevert(_selector(eoaRet));
        eoaConfirmBlocked = true;
        console2.log("single owner EOA confirmShutdown reverts NotOwner");

        uint256[] memory one = new uint256[](1);
        one[0] = keyA;
        _exec(ownerSafe, replacement, abi.encodeCall(GuardianModule.confirmShutdown, ()), one, false);
        singleSigBlocked = true;
        console2.log("single Safe signature reverts GS020");

        _exec(ownerSafe, replacement, abi.encodeCall(GuardianModule.confirmShutdown, ()), both, false);
        safeConfirmBlocked = true;
        console2.log("threshold Safe confirmShutdown does not shut the vault");

        vm.prank(ownerSafe);
        (bool direct, bytes memory directRet) = replacement.call(abi.encodeCall(GuardianModule.confirmShutdown, ()));
        if (direct) revert SafeExecFailed();
        if (_selector(directRet) != TestnetVault.NotAllowed.selector) revert UnexpectedRevert(_selector(directRet));
        directSafeConfirmBlocked = true;
        if (TestnetVault(VAULT).isShutdown() || module.shutdownConfirmed()) revert VaultAlreadyShut();
        if (GuardianModule(MODULE).twoKeyShutdown()) revert UnexpectedProfile();
        console2.log("direct safe confirmShutdown reverts NotAllowed");
        console2.log("live module twoKeyShutdown still false");
    }

    function _oldModuleStillShuts() internal {
        TestnetVault vault = TestnetVault(VAULT);
        if (vault.isShutdown()) revert VaultAlreadyShut();
        vm.prank(GUARDIAN);
        GuardianModule(MODULE).shutdownVault();
        if (!vault.isShutdown() || GuardianModule(MODULE).shutdownAt() == 0) revert OldModuleDidNotShut();
        oldModuleShutVault = true;
        console2.log("old module shutdownVault succeeded");
        console2.log("old module still holds EMERGENCY_MANAGER");

        if (vault.maxDeposit(DEPLOYER) != 0) revert DepositStillOpen();
        depositor = address(uint160(uint256(keccak256("veriyield.guardian-redeploy.depositor"))));
        _mint(depositor, 1);
        vm.startPrank(depositor);
        IERC20(TestnetConstants.USDC).forceApprove(VAULT, 1);
        (bool deposited,) = VAULT.call(abi.encodeCall(TestnetVault.deposit, (1, depositor)));
        vm.stopPrank();
        if (deposited) revert DepositStillOpen();
        depositClosedAfterShutdown = true;
        console2.log("deposit after shutdown reverted");

        uint256 beforeCash = IERC20(TestnetConstants.USDC).balanceOf(DEPLOYER);
        uint256 beforeShares = vault.balanceOf(DEPLOYER);
        if (beforeShares < ROUND_TRIP || vault.maxWithdraw(DEPLOYER) < ROUND_TRIP) revert WithdrawFailed(beforeShares);
        vm.prank(DEPLOYER);
        uint256 burned = vault.withdraw(ROUND_TRIP, DEPLOYER, DEPLOYER);
        uint256 got = IERC20(TestnetConstants.USDC).balanceOf(DEPLOYER) - beforeCash;
        if (got != ROUND_TRIP || burned == 0) revert WithdrawFailed(got);
        if (vault.balanceOf(DEPLOYER) != beforeShares - burned) revert WithdrawFailed(got);
        holderWithdrawn = got;
        withdrawAfterShutdown = true;
        console2.log("holder", DEPLOYER);
        console2.log("holder withdrew after shutdown", got);
    }

    function _roundTrip(bool beforeShutdown) internal {
        TestnetVault vault = TestnetVault(VAULT);
        if (vault.isShutdown()) revert VaultAlreadyShut();
        if (depositor == address(0)) {
            depositor = address(uint160(uint256(keccak256("veriyield.guardian-redeploy.depositor"))));
        }
        uint256 assets = vault.totalAssets();
        uint256 supply = vault.totalSupply();
        uint256 idle = vault.totalIdle();
        uint256 debt = vault.totalDebt();
        if (vault.maxDeposit(depositor) < ROUND_TRIP) revert DepositsClosed();
        _mint(depositor, ROUND_TRIP);
        uint256 cash = IERC20(TestnetConstants.USDC).balanceOf(depositor);
        uint256 shares = vault.balanceOf(depositor);
        vm.startPrank(depositor);
        IERC20(TestnetConstants.USDC).forceApprove(VAULT, ROUND_TRIP);
        vault.deposit(ROUND_TRIP, depositor);
        uint256 quoted = vault.maxWithdraw(depositor);
        vault.withdraw(quoted, depositor, depositor);
        vm.stopPrank();
        if (vault.totalAssets() != assets || vault.totalSupply() != supply || vault.totalIdle() != idle
            || vault.totalDebt() != debt) {
            revert RoundTripChanged();
        }
        if (vault.balanceOf(depositor) != shares) revert RoundTripChanged();
        if (IERC20(TestnetConstants.USDC).balanceOf(depositor) != cash) revert RoundTripChanged();
        if (vault.isShutdown()) revert VaultAlreadyShut();
        if (beforeShutdown) roundTripBefore = true;
        else roundTripAfter = true;
        console2.log(beforeShutdown ? "round trip before shutdown" : "round trip after failed confirm", ROUND_TRIP);
        console2.log("maxDeposit", vault.maxDeposit(depositor));
    }

    function _closingChecks() internal view {
        if (GuardianModule(V1_MODULE).twoKeyShutdown() != v1TwoKeyAtStart) revert V1WasTouched();
        if (TestnetVault(V1_VAULT).isShutdown() != v1VaultShutAtStart) revert V1WasTouched();
        if (OracleDepositHook(HOOK).GUARDIAN_MODULE() != MODULE) revert V1WasTouched();
        if (AllocatorGuard(GUARD).GUARDIAN_MODULE() != MODULE) revert V1WasTouched();
        if (VeriYieldRoleManager(ROLE_MANAGER).GUARDIAN_MODULE() != MODULE) revert V1WasTouched();
        if (TestnetDirectAaveStrategy(STRATEGY).emergencyAdmin() != MODULE) revert V1WasTouched();
        if (GuardianModule(MODULE).OWNER_SAFE() != SEC) revert WrongOwner(SEC);
    }

    function _logSummary() internal {
        v1Untouched = true;
        console2.log("v1 twoKey unchanged", V1_MODULE);
        console2.log("hook still names live module", HOOK);
        console2.log("guard still names live module", GUARD);
        console2.log("strategy emergencyAdmin still live module", STRATEGY);
        console2.log("reporter", REPORTER);
        console2.log("--- summary ---");
        console2.log("summary block", forkBlock);
        console2.log("summary safe", ownerSafe);
        console2.log("summary threshold", safeThreshold);
        console2.log("summary usedRealSafe", usedRealSafe);
        console2.log("summary replacement", replacement);
        console2.log("summary roleGrantBlocked", roleGrantBlocked);
        console2.log("summary roleRevokeBlocked", roleRevokeBlocked);
        console2.log("summary roleBatchBlocked", roleBatchBlocked);
        console2.log("summary cancellerNotSent", cancellerNotSent);
        console2.log("summary roundTripBefore", roundTripBefore);
        console2.log("summary safeExecsRan", safeExecsRan);
        console2.log("summary twoKeyFromSafe", twoKeyFromSafe);
        console2.log("summary eoaConfirmBlocked", eoaConfirmBlocked);
        console2.log("summary singleSigBlocked", singleSigBlocked);
        console2.log("summary safeConfirmBlocked", safeConfirmBlocked);
        console2.log("summary oldModuleShutVault", oldModuleShutVault);
        console2.log("summary withdrawAfterShutdown", withdrawAfterShutdown);
        console2.log("summary depositClosedAfterShutdown", depositClosedAfterShutdown);
        console2.log("summary holderWithdrawn", holderWithdrawn);
        console2.log("summary contract change required");
        console2.log("summary no broadcast");
    }

    function _requireRoleRevert(bytes memory data) internal {
        vm.prank(TL72);
        (bool ok, bytes memory ret) = ROLE_MANAGER.call(data);
        if (ok) revert RoleTransferSucceeded();
        if (_selector(ret) != VeriYieldRoleManager.ForbiddenRole.selector) revert UnexpectedRevert(_selector(ret));
        uint256 bits = _decodeBits(ret);
        if (bits != VaultRoles.EMERGENCY_MANAGER) revert UnexpectedRevert(_selector(ret));
        roleRevertBits = bits;
    }

    function _exec(address safe, address to, bytes memory data, uint256[] memory keys, bool expectOk) internal {
        bytes memory sigs;
        if (usedRealSafe) sigs = _sign(safe, to, data, keys);
        else sigs = new bytes(keys.length * 65);
        (bool ok, bytes memory ret) = safe.call(
            abi.encodeCall(
                ISafeSetup.execTransaction,
                (to, 0, data, 0, 0, 0, 0, address(0), payable(address(0)), sigs)
            )
        );
        if (expectOk) {
            if (!ok) revert UnexpectedRevert(_selector(ret));
            return;
        }
        if (ok) revert SafeExecFailed();
        if (usedRealSafe) {
            if (!_isString(ret, keys.length < 2 ? "GS020" : "GS013")) revert UnexpectedRevert(_selector(ret));
        } else if (keys.length < 2) {
            if (!_isString(ret, "GS020")) revert UnexpectedRevert(_selector(ret));
        }
    }

    function _sign(address safe, address to, bytes memory data, uint256[] memory keys)
        internal
        view
        returns (bytes memory sigs)
    {
        uint256[] memory ordered = _sortedKeys(keys);
        bytes32 hash = _safeHash(safe, to, data);
        uint256 n = ordered.length;
        for (uint256 i = 0; i < n; i++) {
            sigs = abi.encodePacked(sigs, _oneSig(ordered[i], hash));
        }
    }

    function _sortedKeys(uint256[] memory keys) internal pure returns (uint256[] memory ordered) {
        uint256 n = keys.length;
        ordered = new uint256[](n);
        for (uint256 i = 0; i < n; i++) ordered[i] = keys[i];
        for (uint256 i = 0; i < n; i++) {
            for (uint256 j = i + 1; j < n; j++) {
                if (vm.addr(ordered[j]) < vm.addr(ordered[i])) {
                    (ordered[i], ordered[j]) = (ordered[j], ordered[i]);
                }
            }
        }
    }

    function _safeHash(address safe, address to, bytes memory data) internal view returns (bytes32) {
        uint256 nonce_ = ISafeSetup(safe).nonce();
        return ISafeSetup(safe).getTransactionHash(to, 0, data, 0, 0, 0, 0, address(0), address(0), nonce_);
    }

    function _oneSig(uint256 key, bytes32 hash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, hash);
        return abi.encodePacked(r, s, v);
    }

    function _bothKeys() internal view returns (uint256[] memory keys) {
        keys = new uint256[](2);
        keys[0] = keyA;
        keys[1] = keyB;
    }

    function _cancellerOuter(address timelock, bytes32 salt, bytes memory grant, bytes memory revoke)
        internal
        view
        returns (bytes memory scheduleData, bytes memory executeData)
    {
        address[] memory targets = new address[](2);
        targets[0] = timelock;
        targets[1] = timelock;
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = grant;
        payloads[1] = revoke;
        uint256 delay = TimelockController(payable(timelock)).getMinDelay();
        scheduleData =
            abi.encodeCall(TimelockController.scheduleBatch, (targets, values, payloads, bytes32(0), salt, delay));
        executeData = abi.encodeCall(TimelockController.executeBatch, (targets, values, payloads, bytes32(0), salt));
    }

    function _cancellerScheduled(address timelock, bytes32 salt, bytes memory grant, bytes memory revoke)
        internal
        view
        returns (bool)
    {
        address[] memory targets = new address[](2);
        targets[0] = timelock;
        targets[1] = timelock;
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = grant;
        payloads[1] = revoke;
        bytes32 id = TimelockController(payable(timelock)).hashOperationBatch(targets, values, payloads, bytes32(0), salt);
        return TimelockController(payable(timelock)).isOperation(id);
    }

    function _requireProposer(address timelock, address who) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        if (!tl.hasRole(tl.PROPOSER_ROLE(), who)) revert NotProposer(who);
    }

    function _requireExecutor(address timelock, address who) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        if (!tl.hasRole(tl.EXECUTOR_ROLE(), who)) revert NotProposer(who);
    }

    function _threshold(address safe) internal view returns (uint256) {
        (bool ok, bytes memory data) = safe.staticcall(abi.encodeWithSignature("getThreshold()"));
        if (!ok || data.length < 32) return 0;
        return abi.decode(data, (uint256));
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert MintFailed();
    }

    function _decodeBits(bytes memory ret) internal pure returns (uint256 bits) {
        if (ret.length < 36) return 0;
        bytes memory payload = new bytes(ret.length - 4);
        for (uint256 i = 0; i < payload.length; i++) payload[i] = ret[i + 4];
        bits = abi.decode(payload, (uint256));
    }

    function _selector(bytes memory data) internal pure returns (bytes4 sel) {
        if (data.length < 4) return bytes4(0);
        assembly {
            sel := mload(add(data, 32))
        }
    }

    function _isString(bytes memory ret, string memory expected) internal pure returns (bool) {
        if (ret.length < 68 || _selector(ret) != 0x08c379a0) return false;
        bytes memory payload = new bytes(ret.length - 4);
        for (uint256 i = 0; i < payload.length; i++) payload[i] = ret[i + 4];
        return keccak256(bytes(abi.decode(payload, (string)))) == keccak256(bytes(expected));
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
