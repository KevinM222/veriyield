// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @notice Fork-only rehearsal of replacing the temporary Base Sepolia v2 signers.
///
/// `forge script` with no broadcast flag impersonates the temporary SEC to
/// schedule, warps the 60-second delay, and impersonates the temporary CL to
/// execute. Nothing is sent. This file has no broadcast path and does not read
/// a private key. Chain 8453 reverts.
///
/// `NEW_PROPOSERS` is a comma-separated list. It has to be non-empty and cannot
/// include the temporary signers or the deployer. `NEW_EXECUTORS` and
/// `NEW_CANCELLERS` are optional and default to the proposers. `NEW_GUARDIAN`
/// and `NEW_ALLOCATOR`, when set, are rotated by timelock 72 in the same batch.
///
/// On each timelock the operation is one `scheduleBatch`: grant the new roles,
/// then revoke the temporary signers' proposer, executor, and canceller roles.
/// The guardian module keeps `CANCELLER_ROLE`. That role is how `cancelTimelockOp`
/// calls `cancel`. `OWNER_SAFE` and the role-manager owner have no setter.
///
/// Addresses were read from Base Sepolia on 2026-12-09. This script does not
/// read or write `deployments/`.
contract RotateV2Signers is Script {
    address public constant TL48 = 0xf0039755b96FC96351C2C8e6637d0De0958fFeCa;
    address public constant TL72 = 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2;
    address public constant MODULE = 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD;
    address public constant GUARD = 0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE;
    address public constant ROLE_MANAGER = 0x8D81219A877117A613F2Ce6aF68EF843cF1de325;
    address public constant VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;

    /// @dev Temporary SEC. Proposer, executor, and canceller on both v2 timelocks.
    /// `OWNER_SAFE` on the guardian module. An EOA.
    address public constant SEC = 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2;
    /// @dev Temporary CL. Same three timelock roles. An EOA.
    address public constant CL = 0x76360B6e54132e35F009BA5C9467221093b33f75;
    /// @dev Deployer. Holds no v2 timelock role. Was granted `DEFAULT_ADMIN_ROLE`
    /// in the timelock constructor and revoked in the same deployment transaction.
    address public constant DEPLOYER = 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5;
    address public constant GUARDIAN = 0xb1d573Af3cD813530858E675a977DC9D29E51d89;
    /// @dev The v2 allocator EOA. Not a timelock proposer.
    address public constant ALLOCATOR = 0x269fF19bF193aF132cE31f906C94FeBb25383A4c;
    address public constant V1_KEEPER = 0x50fbcf3d2BF63C923b8f710A82AA919714B06513;

    /// @dev First block with code at timelock 48. Both timelocks, the module,
    /// the guard, and the role manager were created in this block on 2026-12-09.
    uint256 public constant ROLE_LOG_START = 68_038_503;
    /// @dev `https://sepolia.base.org` rejects `eth_getLogs` ranges above 200 blocks.
    uint256 public constant LOG_WINDOW = 199;

    bytes32 public constant SALT_48 = keccak256("veriyield.rotate.v2.signers.tl48");
    bytes32 public constant SALT_72 = keccak256("veriyield.rotate.v2.signers.tl72");

    struct PlannedCall {
        address target;
        uint256 value;
        bytes data;
    }

    struct Holder {
        address timelock;
        bytes32 role;
        address account;
        bool active;
    }

    address[] public proposers;
    address[] public executors;
    address[] public cancellers;
    address public newGuardian;
    address public newAllocator;
    bool public rotateGuardian;
    bool public rotateAllocator;

    PlannedCall[] internal tl48Calls;
    PlannedCall[] internal tl72Calls;
    Holder[] public holders;

    bytes public tl48Schedule;
    bytes public tl72Schedule;
    bytes public tl48Execute;
    bytes public tl72Execute;

    uint256 public delayBefore;
    uint256 public roleLogHead;
    uint256 public roleLogEvents;

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error EmptySigners();
    error ZeroSigner();
    error TempSigner(address who);
    error DeployerSigner(address who);
    error DuplicateSigner(address who);
    error UnexpectedHolder(address timelock, bytes32 role, address account);
    error MissingHolder(address timelock, bytes32 role, address account);
    error RoleLogMismatch(address timelock, bytes32 role, address account);
    error LogScanFailed(address timelock, uint256 fromBlock, uint256 toBlock);
    error UnexpectedDelay(uint256 delay);
    error DelayChanged(uint256 earlier, uint256 later);
    error OpenExecutor();
    error NotTempProposer(address who);
    error ModuleCancellerMissing(address timelock);
    error WrongOwner(address owner);
    error WrongGuardian(address guardian);
    error WrongAllocator(address allocator);
    error WrongVault(address vault);
    error WrongTimelock(address timelock);
    error VaultAlreadyShut();
    error TwoKeyAlreadyOn();
    error AdminDrift(address timelock, address account);
    error GrantMissing(address timelock, bytes32 role, address account);
    error RevokeFailed(address timelock, bytes32 role, address account);
    error GuardianUnchanged(address guardian);
    error AllocatorUnchanged(address allocator);
    error BatchIncludesAdmin();
    error NoCode(address who);

    function run() external {
        _run(_broadcasting());
    }

    /// @notice {run} with an explicit broadcast bit. `true` always reverts.
    /// There is no send path and no key is read.
    function runAs(bool broadcasting) external {
        _run(broadcasting);
    }

    /// @notice Reject an empty list, the zero address, either temporary signer,
    /// the deployer, and duplicates inside one list. The same address may appear
    /// in more than one list: a proposer who is also the executor is the default.
    function resolveSigners(
        address[] memory proposers_,
        address[] memory executors_,
        address[] memory cancellers_,
        bool executorsSupplied,
        bool cancellersSupplied
    ) public pure returns (address[] memory p, address[] memory e, address[] memory c) {
        if (proposers_.length == 0) revert EmptySigners();
        p = proposers_;
        e = executorsSupplied ? executors_ : proposers_;
        c = cancellersSupplied ? cancellers_ : proposers_;
        if (e.length == 0 || c.length == 0) revert EmptySigners();
        _validateList(p);
        _validateList(e);
        _validateList(c);
    }

    function _run(bool broadcasting) internal {
        if (broadcasting) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        _loadInputs();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);

        _identity();
        delayBefore = TimelockController(payable(TL48)).getMinDelay();
        _requireDelay(TL48);
        _requireDelay(TL72);
        _enumerate();
        _requireCurrentRoles();
        _logRedeployOnly();
        _buildBatches();
        _logPlan();
        _scheduleAndExecute(TL48, SALT_48, tl48Calls);
        _scheduleAndExecute(TL72, SALT_72, tl72Calls);
        _postflight();
        _logRenounceAlternative();
        _logSummary();
    }

    function _loadInputs() internal {
        if (!vm.envExists("NEW_PROPOSERS")) revert EmptySigners();
        string memory raw = vm.envString("NEW_PROPOSERS");
        if (bytes(raw).length == 0) revert EmptySigners();
        bool executorsSupplied =
            vm.envExists("NEW_EXECUTORS") && bytes(vm.envString("NEW_EXECUTORS")).length != 0;
        bool cancellersSupplied =
            vm.envExists("NEW_CANCELLERS") && bytes(vm.envString("NEW_CANCELLERS")).length != 0;
        address[] memory executorsIn =
            executorsSupplied ? vm.envAddress("NEW_EXECUTORS", ",") : new address[](0);
        address[] memory cancellersIn =
            cancellersSupplied ? vm.envAddress("NEW_CANCELLERS", ",") : new address[](0);
        (proposers, executors, cancellers) =
            resolveSigners(vm.envAddress("NEW_PROPOSERS", ","), executorsIn, cancellersIn, executorsSupplied, cancellersSupplied);

        newGuardian = vm.envOr("NEW_GUARDIAN", address(0));
        if (newGuardian != address(0)) {
            _rejectSigner(newGuardian);
            rotateGuardian = true;
        }
        newAllocator = vm.envOr("NEW_ALLOCATOR", address(0));
        if (newAllocator != address(0)) {
            _rejectSigner(newAllocator);
            rotateAllocator = true;
        }
    }

    function _identity() internal view {
        if (TL48.code.length == 0 || TL72.code.length == 0) revert NoCode(TL48);
        if (MODULE.code.length == 0 || GUARD.code.length == 0 || VAULT.code.length == 0) revert NoCode(MODULE);
        if (ROLE_MANAGER.code.length == 0) revert NoCode(ROLE_MANAGER);
        GuardianModule module = GuardianModule(MODULE);
        if (module.OWNER_SAFE() != SEC) revert WrongOwner(module.OWNER_SAFE());
        if (module.guardian() != GUARDIAN) revert WrongGuardian(module.guardian());
        if (module.VAULT() != VAULT) revert WrongVault(module.VAULT());
        if (module.TIMELOCK_48() != TL48 || module.TIMELOCK_72() != TL72) revert WrongTimelock(module.TIMELOCK_72());
        if (module.twoKeyShutdown()) revert TwoKeyAlreadyOn();
        if (TestnetVault(VAULT).isShutdown()) revert VaultAlreadyShut();
        AllocatorGuard guard = AllocatorGuard(GUARD);
        if (guard.VAULT() != VAULT || guard.TIMELOCK() != TL72 || guard.GUARDIAN_MODULE() != MODULE) {
            revert WrongTimelock(guard.TIMELOCK());
        }
        if (!guard.allocators(ALLOCATOR)) revert WrongAllocator(ALLOCATOR);
        if (guard.allocators(V1_KEEPER) || guard.allocators(SEC) || guard.allocators(CL) || guard.allocators(DEPLOYER)) {
            revert WrongAllocator(V1_KEEPER);
        }
        VeriYieldRoleManager manager = VeriYieldRoleManager(ROLE_MANAGER);
        if (manager.OWNER() != TL72) revert WrongOwner(manager.OWNER());
        if (manager.vault() != VAULT) revert WrongVault(manager.vault());
        if (TestnetVault(VAULT).role_manager() != ROLE_MANAGER) revert WrongVault(TestnetVault(VAULT).role_manager());
        console2.log("block", block.number);
        console2.log("timelock48", TL48);
        console2.log("timelock72", TL72);
        console2.log("delay", TimelockController(payable(TL48)).getMinDelay());
        console2.log("guardian", module.guardian());
        console2.log("allocator", ALLOCATOR);
        console2.log("rotate guardian", rotateGuardian);
        console2.log("rotate allocator", rotateAllocator);
    }

    /// @dev Replay `RoleGranted` / `RoleRevoked` from the creation block through
    /// `VERIYIELD_ROLE_LOG_HEAD` (default: the fork head). The public RPC serves
    /// at most 200 blocks per `eth_getLogs`.
    function _enumerate() internal {
        uint256 head = vm.envOr("VERIYIELD_ROLE_LOG_HEAD", uint256(0));
        if (head == 0 || head > block.number) head = block.number;
        if (head < ROLE_LOG_START) head = ROLE_LOG_START;
        roleLogHead = head;
        console2.log("role log start", ROLE_LOG_START);
        console2.log("role log head", head);
        _scan(TL48, head);
        _scan(TL72, head);
        console2.log("role log events", roleLogEvents);
        _printTable(TL48);
        _printTable(TL72);
    }

    function _scan(address timelock, uint256 head) internal {
        uint256 from = ROLE_LOG_START;
        while (from <= head) {
            uint256 to = from + LOG_WINDOW;
            if (to > head) to = head;
            Vm.EthGetLogs[] memory logs = _fetchLogs(timelock, from, to);
            for (uint256 i = 0; i < logs.length; i++) {
                if (logs[i].removed || logs[i].topics.length < 3) continue;
                bytes32 topic0 = logs[i].topics[0];
                bool isGrant = topic0 == keccak256("RoleGranted(bytes32,address,address)");
                bool isRevoke = topic0 == keccak256("RoleRevoked(bytes32,address,address)");
                if (!isGrant && !isRevoke) continue;
                bytes32 role = logs[i].topics[1];
                address account = address(uint160(uint256(logs[i].topics[2])));
                _apply(timelock, role, account, isGrant);
                roleLogEvents++;
                console2.log(isGrant ? "role log grant" : "role log revoke", timelock);
                console2.log(_roleName(timelock, role));
                console2.log(account);
                console2.log("role log block", logs[i].blockNumber);
            }
            if ((from - ROLE_LOG_START) / (LOG_WINDOW + 1) % 1000 == 0) {
                console2.log("role log scan", from);
            }
            if (to == head) break;
            from = to + 1;
        }
    }

    function _fetchLogs(address timelock, uint256 from, uint256 to)
        internal
        view
        returns (Vm.EthGetLogs[] memory logs)
    {
        bytes32[] memory topics = new bytes32[](0);
        for (uint256 attempt = 0; attempt < 4; attempt++) {
            try vm.eth_getLogs(from, to, timelock, topics) returns (Vm.EthGetLogs[] memory got) {
                return got;
            } catch {
                if (attempt == 3) revert LogScanFailed(timelock, from, to);
            }
        }
        revert LogScanFailed(timelock, from, to);
    }

    function _apply(address timelock, bytes32 role, address account, bool active) internal {
        for (uint256 i = 0; i < holders.length; i++) {
            if (holders[i].timelock == timelock && holders[i].role == role && holders[i].account == account) {
                holders[i].active = active;
                return;
            }
        }
        holders.push(Holder({timelock: timelock, role: role, account: account, active: active}));
    }

    function _printTable(address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        console2.log("role table timelock", timelock);
        for (uint256 i = 0; i < holders.length; i++) {
            if (holders[i].timelock != timelock) continue;
            bool live = tl.hasRole(holders[i].role, holders[i].account);
            console2.log("role table", _roleName(timelock, holders[i].role));
            console2.log(holders[i].account);
            console2.log("role table log", holders[i].active);
            console2.log("role table hasRole", live);
        }
        _printKnown(tl, SEC);
        _printKnown(tl, CL);
        _printKnown(tl, DEPLOYER);
        _printKnown(tl, MODULE);
        _printKnown(tl, timelock);
        _printKnown(tl, GUARDIAN);
        _printKnown(tl, ALLOCATOR);
        _printKnown(tl, address(0));
    }

    function _printKnown(TimelockController tl, address account) internal view {
        console2.log("known", account);
        console2.log("known proposer", tl.hasRole(tl.PROPOSER_ROLE(), account));
        console2.log("known executor", tl.hasRole(tl.EXECUTOR_ROLE(), account));
        console2.log("known canceller", tl.hasRole(tl.CANCELLER_ROLE(), account));
        console2.log("known admin", tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), account));
    }

    function _requireCurrentRoles() internal view {
        _requireTimelock(TL48);
        _requireTimelock(TL72);
        _requireLogsMatch(TL48);
        _requireLogsMatch(TL72);
    }

    function _requireTimelock(address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert OpenExecutor();
        if (tl.getRoleAdmin(tl.PROPOSER_ROLE()) != tl.DEFAULT_ADMIN_ROLE()) revert AdminDrift(timelock, timelock);
        _requireTemp(tl, SEC);
        _requireTemp(tl, CL);
        if (tl.hasRole(tl.PROPOSER_ROLE(), DEPLOYER) || tl.hasRole(tl.EXECUTOR_ROLE(), DEPLOYER)
            || tl.hasRole(tl.CANCELLER_ROLE(), DEPLOYER) || tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), DEPLOYER)) {
            revert UnexpectedHolder(timelock, tl.DEFAULT_ADMIN_ROLE(), DEPLOYER);
        }
        if (!tl.hasRole(tl.CANCELLER_ROLE(), MODULE)) revert ModuleCancellerMissing(timelock);
        if (tl.hasRole(tl.PROPOSER_ROLE(), MODULE) || tl.hasRole(tl.EXECUTOR_ROLE(), MODULE)) {
            revert UnexpectedHolder(timelock, tl.PROPOSER_ROLE(), MODULE);
        }
        if (!tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), timelock)) revert MissingHolder(timelock, tl.DEFAULT_ADMIN_ROLE(), timelock);
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), SEC) || tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), CL)
            || tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), MODULE) || tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), address(0))) {
            revert AdminDrift(timelock, SEC);
        }
    }

    function _requireTemp(TimelockController tl, address who) internal view {
        if (!tl.hasRole(tl.PROPOSER_ROLE(), who) || !tl.hasRole(tl.EXECUTOR_ROLE(), who)
            || !tl.hasRole(tl.CANCELLER_ROLE(), who)) {
            revert NotTempProposer(who);
        }
    }

    function _requireLogsMatch(address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        for (uint256 i = 0; i < holders.length; i++) {
            if (holders[i].timelock != timelock) continue;
            bool live = tl.hasRole(holders[i].role, holders[i].account);
            if (live != holders[i].active) revert RoleLogMismatch(timelock, holders[i].role, holders[i].account);
            if (!holders[i].active) continue;
            if (!_expectedActive(timelock, holders[i].role, holders[i].account)) {
                revert UnexpectedHolder(timelock, holders[i].role, holders[i].account);
            }
        }
        _requireLogged(timelock, tl.PROPOSER_ROLE(), SEC);
        _requireLogged(timelock, tl.PROPOSER_ROLE(), CL);
        _requireLogged(timelock, tl.EXECUTOR_ROLE(), SEC);
        _requireLogged(timelock, tl.EXECUTOR_ROLE(), CL);
        _requireLogged(timelock, tl.CANCELLER_ROLE(), SEC);
        _requireLogged(timelock, tl.CANCELLER_ROLE(), CL);
        _requireLogged(timelock, tl.CANCELLER_ROLE(), MODULE);
        _requireLogged(timelock, tl.DEFAULT_ADMIN_ROLE(), timelock);
    }

    function _requireLogged(address timelock, bytes32 role, address account) internal view {
        for (uint256 i = 0; i < holders.length; i++) {
            if (holders[i].timelock == timelock && holders[i].role == role && holders[i].account == account
                && holders[i].active) {
                return;
            }
        }
        revert MissingHolder(timelock, role, account);
    }

    function _expectedActive(address timelock, bytes32 role, address account) internal view returns (bool) {
        TimelockController tl = TimelockController(payable(timelock));
        if (role == tl.DEFAULT_ADMIN_ROLE()) return account == timelock;
        if (role == tl.PROPOSER_ROLE() || role == tl.EXECUTOR_ROLE()) return account == SEC || account == CL;
        if (role == tl.CANCELLER_ROLE()) return account == SEC || account == CL || account == MODULE;
        return false;
    }

    function _logRedeployOnly() internal view {
        GuardianModule module = GuardianModule(MODULE);
        console2.log("cannot rotate without redeploy: OWNER_SAFE", module.OWNER_SAFE());
        console2.log("OWNER_SAFE is immutable. GuardianModule has no owner setter.");
        console2.log("cannot rotate without redeploy: role manager OWNER", VeriYieldRoleManager(ROLE_MANAGER).OWNER());
        console2.log("role manager OWNER is immutable and is already timelock 72");
        console2.log("setGuardian is callable by timelock 72");
        console2.log("setAllocator is callable by the guard TIMELOCK, which is timelock 72");
        if (!rotateGuardian) console2.log("NEW_GUARDIAN unset; guardian stays", GUARDIAN);
        if (!rotateAllocator) console2.log("NEW_ALLOCATOR unset; allocator stays", ALLOCATOR);
    }

    function _buildBatches() internal {
        _pushRoles(TL48, tl48Calls);
        _pushRoles(TL72, tl72Calls);
        if (rotateGuardian) {
            tl72Calls.push(
                PlannedCall({
                    target: MODULE,
                    value: 0,
                    data: abi.encodeCall(GuardianModule.setGuardian, (newGuardian))
                })
            );
        }
        if (rotateAllocator) {
            tl72Calls.push(
                PlannedCall({
                    target: GUARD,
                    value: 0,
                    data: abi.encodeCall(AllocatorGuard.setAllocator, (ALLOCATOR, false))
                })
            );
            tl72Calls.push(
                PlannedCall({
                    target: GUARD,
                    value: 0,
                    data: abi.encodeCall(AllocatorGuard.setAllocator, (newAllocator, true))
                })
            );
        }
        _rejectAdminPayloads(tl48Calls);
        _rejectAdminPayloads(tl72Calls);
    }

    function _pushRoles(address timelock, PlannedCall[] storage calls) internal {
        TimelockController tl = TimelockController(payable(timelock));
        for (uint256 i = 0; i < proposers.length; i++) {
            _pushRole(calls, timelock, tl.PROPOSER_ROLE(), proposers[i], true);
        }
        for (uint256 i = 0; i < executors.length; i++) {
            _pushRole(calls, timelock, tl.EXECUTOR_ROLE(), executors[i], true);
        }
        for (uint256 i = 0; i < cancellers.length; i++) {
            _pushRole(calls, timelock, tl.CANCELLER_ROLE(), cancellers[i], true);
        }
        address[2] memory temps = [SEC, CL];
        for (uint256 i = 0; i < temps.length; i++) {
            _pushRole(calls, timelock, tl.CANCELLER_ROLE(), temps[i], false);
            _pushRole(calls, timelock, tl.PROPOSER_ROLE(), temps[i], false);
            _pushRole(calls, timelock, tl.EXECUTOR_ROLE(), temps[i], false);
        }
    }

    function _pushRole(PlannedCall[] storage calls, address timelock, bytes32 role, address account, bool grant)
        internal
    {
        bytes memory data = grant
            ? abi.encodeCall(IAccessControl.grantRole, (role, account))
            : abi.encodeCall(IAccessControl.revokeRole, (role, account));
        calls.push(PlannedCall({target: timelock, value: 0, data: data}));
    }

    function _rejectAdminPayloads(PlannedCall[] storage calls) internal view {
        bytes4 grantSel = IAccessControl.grantRole.selector;
        bytes4 revokeSel = IAccessControl.revokeRole.selector;
        for (uint256 i = 0; i < calls.length; i++) {
            bytes memory data = calls[i].data;
            if (data.length < 4) continue;
            bytes4 sel;
            assembly {
                sel := mload(add(data, 32))
            }
            if (sel != grantSel && sel != revokeSel) continue;
            if (calls[i].target != TL48 && calls[i].target != TL72) continue;
            bytes32 role;
            assembly {
                role := mload(add(data, 36))
            }
            if (role == bytes32(0)) revert BatchIncludesAdmin();
        }
    }

    function _logPlan() internal {
        console2.log("--- plan ---");
        console2.log("schedule from", SEC);
        console2.log("execute from", CL);
        console2.log("delay seconds", delayBefore);
        console2.log("a temp canceller can cancel this batch during the delay");
        console2.log("renounceRole alternative is printed after execute and is not sent");
        _logCalls("tl48", tl48Calls);
        _logCalls("tl72", tl72Calls);
        (tl48Schedule, tl48Execute) = _encodeOuter(TL48, SALT_48, tl48Calls, delayBefore);
        (tl72Schedule, tl72Execute) = _encodeOuter(TL72, SALT_72, tl72Calls, delayBefore);
        console2.log("live schedule from", SEC);
        console2.log("live schedule to", TL48);
        console2.log("live schedule tl48 data");
        console2.logBytes(tl48Schedule);
        console2.log("live execute from", CL);
        console2.log("live execute to", TL48);
        console2.log("live execute tl48 data");
        console2.logBytes(tl48Execute);
        console2.log("live schedule from", SEC);
        console2.log("live schedule to", TL72);
        console2.log("live schedule tl72 data");
        console2.logBytes(tl72Schedule);
        console2.log("live execute from", CL);
        console2.log("live execute to", TL72);
        console2.log("live execute tl72 data");
        console2.logBytes(tl72Execute);
    }

    function _logCalls(string memory label, PlannedCall[] storage calls) internal view {
        console2.log("batch", label);
        console2.log("batch len", calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            console2.log("batch index", i);
            console2.log("batch target", calls[i].target);
            console2.logBytes(calls[i].data);
        }
    }

    function _encodeOuter(address timelock, bytes32 salt, PlannedCall[] storage calls, uint256 delay)
        internal
        view
        returns (bytes memory scheduleData, bytes memory executeData)
    {
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) = _arrays(calls);
        scheduleData =
            abi.encodeCall(TimelockController.scheduleBatch, (targets, values, payloads, bytes32(0), salt, delay));
        executeData = abi.encodeCall(TimelockController.executeBatch, (targets, values, payloads, bytes32(0), salt));
        if (_selector(scheduleData) != TimelockController.scheduleBatch.selector) revert BatchIncludesAdmin();
        if (_selector(executeData) != TimelockController.executeBatch.selector) revert BatchIncludesAdmin();
        TimelockController tl = TimelockController(payable(timelock));
        console2.log("operation", timelock);
        console2.logBytes32(tl.hashOperationBatch(targets, values, payloads, bytes32(0), salt));
    }

    function _scheduleAndExecute(address timelock, bytes32 salt, PlannedCall[] storage calls) internal {
        TimelockController tl = TimelockController(payable(timelock));
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) = _arrays(calls);
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), salt);
        uint256 delay = tl.getMinDelay();
        if (delay != delayBefore) revert UnexpectedDelay(delay);
        if (!tl.isOperation(id)) {
            vm.prank(SEC);
            tl.scheduleBatch(targets, values, payloads, bytes32(0), salt, delay);
            console2.log("scheduled by", SEC);
            console2.log("scheduled on", timelock);
        }
        uint256 readyAt = tl.getTimestamp(id);
        console2.log("readyAt", readyAt);
        if (readyAt > 1 && block.timestamp < readyAt) vm.warp(readyAt);
        if (!tl.isOperationDone(id)) {
            vm.prank(CL);
            tl.executeBatch(targets, values, payloads, bytes32(0), salt);
            console2.log("executed by", CL);
            console2.log("executed on", timelock);
        }
    }

    function _arrays(PlannedCall[] storage calls)
        internal
        view
        returns (address[] memory targets, uint256[] memory values, bytes[] memory payloads)
    {
        uint256 n = calls.length;
        targets = new address[](n);
        values = new uint256[](n);
        payloads = new bytes[](n);
        for (uint256 i = 0; i < n; i++) {
            targets[i] = calls[i].target;
            values[i] = calls[i].value;
            payloads[i] = calls[i].data;
        }
    }

    function _postflight() internal view {
        _postTimelock(TL48);
        _postTimelock(TL72);
        if (TimelockController(payable(TL48)).getMinDelay() != delayBefore) {
            revert DelayChanged(delayBefore, TimelockController(payable(TL48)).getMinDelay());
        }
        if (TimelockController(payable(TL72)).getMinDelay() != delayBefore) {
            revert DelayChanged(delayBefore, TimelockController(payable(TL72)).getMinDelay());
        }
        if (GuardianModule(MODULE).OWNER_SAFE() != SEC) revert WrongOwner(GuardianModule(MODULE).OWNER_SAFE());
        if (VeriYieldRoleManager(ROLE_MANAGER).OWNER() != TL72) {
            revert WrongOwner(VeriYieldRoleManager(ROLE_MANAGER).OWNER());
        }
        if (rotateGuardian) {
            if (GuardianModule(MODULE).guardian() != newGuardian) revert GuardianUnchanged(GuardianModule(MODULE).guardian());
        } else if (GuardianModule(MODULE).guardian() != GUARDIAN) {
            revert GuardianUnchanged(GuardianModule(MODULE).guardian());
        }
        if (rotateAllocator) {
            if (!AllocatorGuard(GUARD).allocators(newAllocator)) revert AllocatorUnchanged(newAllocator);
            if (newAllocator != ALLOCATOR && AllocatorGuard(GUARD).allocators(ALLOCATOR)) {
                revert AllocatorUnchanged(ALLOCATOR);
            }
        } else if (!AllocatorGuard(GUARD).allocators(ALLOCATOR)) {
            revert AllocatorUnchanged(ALLOCATOR);
        }
        if (TestnetVault(VAULT).isShutdown()) revert VaultAlreadyShut();
        if (GuardianModule(MODULE).twoKeyShutdown()) revert TwoKeyAlreadyOn();
        console2.log("postflight delay", delayBefore);
        console2.log("postflight guardian", GuardianModule(MODULE).guardian());
        console2.log("postflight allocator", newAllocator);
        console2.log("postflight vault open", !TestnetVault(VAULT).isShutdown());
    }

    function _postTimelock(address timelock) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        for (uint256 i = 0; i < proposers.length; i++) {
            if (!tl.hasRole(tl.PROPOSER_ROLE(), proposers[i])) revert GrantMissing(timelock, tl.PROPOSER_ROLE(), proposers[i]);
        }
        for (uint256 i = 0; i < executors.length; i++) {
            if (!tl.hasRole(tl.EXECUTOR_ROLE(), executors[i])) revert GrantMissing(timelock, tl.EXECUTOR_ROLE(), executors[i]);
        }
        for (uint256 i = 0; i < cancellers.length; i++) {
            if (!tl.hasRole(tl.CANCELLER_ROLE(), cancellers[i])) {
                revert GrantMissing(timelock, tl.CANCELLER_ROLE(), cancellers[i]);
            }
        }
        _requireNone(tl, timelock, SEC);
        _requireNone(tl, timelock, CL);
        _requireNone(tl, timelock, DEPLOYER);
        if (!tl.hasRole(tl.CANCELLER_ROLE(), MODULE)) revert ModuleCancellerMissing(timelock);
        if (tl.hasRole(tl.PROPOSER_ROLE(), MODULE) || tl.hasRole(tl.EXECUTOR_ROLE(), MODULE)
            || tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), MODULE)) {
            revert UnexpectedHolder(timelock, tl.DEFAULT_ADMIN_ROLE(), MODULE);
        }
        if (!tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), timelock)) revert AdminDrift(timelock, timelock);
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert OpenExecutor();
        address[8] memory outsiders = [SEC, CL, DEPLOYER, MODULE, GUARDIAN, ALLOCATOR, GUARD, ROLE_MANAGER];
        for (uint256 i = 0; i < outsiders.length; i++) {
            if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), outsiders[i])) revert AdminDrift(timelock, outsiders[i]);
        }
        for (uint256 i = 0; i < holders.length; i++) {
            if (holders[i].timelock != timelock || holders[i].role != tl.DEFAULT_ADMIN_ROLE()) continue;
            if (holders[i].account != timelock && tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), holders[i].account)) {
                revert AdminDrift(timelock, holders[i].account);
            }
        }
        // A new signer holds only the roles this rotation granted.
        for (uint256 i = 0; i < proposers.length; i++) {
            if (!_listed(executors, proposers[i]) && tl.hasRole(tl.EXECUTOR_ROLE(), proposers[i])) {
                revert UnexpectedHolder(timelock, tl.EXECUTOR_ROLE(), proposers[i]);
            }
            if (!_listed(cancellers, proposers[i]) && tl.hasRole(tl.CANCELLER_ROLE(), proposers[i])) {
                revert UnexpectedHolder(timelock, tl.CANCELLER_ROLE(), proposers[i]);
            }
        }
    }

    function _requireNone(TimelockController tl, address timelock, address account) internal view {
        if (tl.hasRole(tl.PROPOSER_ROLE(), account)) revert RevokeFailed(timelock, tl.PROPOSER_ROLE(), account);
        if (tl.hasRole(tl.EXECUTOR_ROLE(), account)) revert RevokeFailed(timelock, tl.EXECUTOR_ROLE(), account);
        if (tl.hasRole(tl.CANCELLER_ROLE(), account)) revert RevokeFailed(timelock, tl.CANCELLER_ROLE(), account);
        if (tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), account)) revert AdminDrift(timelock, account);
    }

    function _logRenounceAlternative() internal view {
        console2.log("--- renounceRole alternative (not sent) ---");
        console2.log("each temporary key calls renounceRole on itself");
        console2.log("order is canceller, then proposer, then executor");
        console2.log("renounceRole is not a timelock operation and cannot be cancelled");
        console2.log("do not use it after the batch: those roles are already revoked");
        address[2] memory temps = [SEC, CL];
        address[2] memory locks = [TL48, TL72];
        for (uint256 t = 0; t < locks.length; t++) {
            TimelockController tl = TimelockController(payable(locks[t]));
            bytes32[3] memory roles = [tl.CANCELLER_ROLE(), tl.PROPOSER_ROLE(), tl.EXECUTOR_ROLE()];
            for (uint256 i = 0; i < temps.length; i++) {
                for (uint256 r = 0; r < roles.length; r++) {
                    console2.log("renounce from", temps[i]);
                    console2.log("renounce to", locks[t]);
                    console2.log(_roleName(locks[t], roles[r]));
                    console2.logBytes(abi.encodeCall(IAccessControl.renounceRole, (roles[r], temps[i])));
                }
            }
        }
    }

    function _logSummary() internal view {
        console2.log("--- summary ---");
        console2.log("summary proposers", proposers.length);
        console2.log("summary executors", executors.length);
        console2.log("summary cancellers", cancellers.length);
        console2.log("summary guardian rotated", rotateGuardian);
        console2.log("summary allocator rotated", rotateAllocator);
        console2.log("summary OWNER_SAFE immutable", GuardianModule(MODULE).OWNER_SAFE());
        console2.log("summary role manager owner immutable", VeriYieldRoleManager(ROLE_MANAGER).OWNER());
        console2.log("summary delay", TimelockController(payable(TL48)).getMinDelay());
        console2.log("summary no broadcast");
    }

    function _requireDelay(address timelock) internal view {
        uint256 delay = TimelockController(payable(timelock)).getMinDelay();
        if (delay != TestnetConstants.DELAY) revert UnexpectedDelay(delay);
    }

    function _validateList(address[] memory list) internal pure {
        for (uint256 i = 0; i < list.length; i++) {
            _rejectSigner(list[i]);
            for (uint256 j = i + 1; j < list.length; j++) {
                if (list[i] == list[j]) revert DuplicateSigner(list[i]);
            }
        }
    }

    function _rejectSigner(address who) internal pure {
        if (who == address(0)) revert ZeroSigner();
        if (who == SEC || who == CL) revert TempSigner(who);
        if (who == DEPLOYER) revert DeployerSigner(who);
    }

    function proposerCount() external view returns (uint256) {
        return proposers.length;
    }

    function _selector(bytes memory data) internal pure returns (bytes4 sel) {
        assembly {
            sel := mload(add(data, 32))
        }
    }

    function _listed(address[] storage list, address who) internal view returns (bool) {
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == who) return true;
        }
        return false;
    }

    function _roleName(address timelock, bytes32 role) internal view returns (string memory) {
        TimelockController tl = TimelockController(payable(timelock));
        if (role == tl.PROPOSER_ROLE()) return "PROPOSER_ROLE";
        if (role == tl.EXECUTOR_ROLE()) return "EXECUTOR_ROLE";
        if (role == tl.CANCELLER_ROLE()) return "CANCELLER_ROLE";
        if (role == tl.DEFAULT_ADMIN_ROLE()) return "DEFAULT_ADMIN_ROLE";
        return vm.toString(role);
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
