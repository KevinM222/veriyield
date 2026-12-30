// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {VerifyLiveSepolia} from "./VerifyLiveSepolia.s.sol";

/// @notice Deploy {TestnetKeeper} and grant it through timelock 72.
///
/// Dry-run by default. `forge script` with no `--broadcast` forks Base Sepolia,
/// deploys a simulated keeper, schedules `setAllocator(keeper, true)`, warps the
/// 60-second delay, and executes. Nothing is sent.
///
/// A broadcast also requires `VERIYIELD_ENABLE_KEEPER=true`. Chain 8453 reverts
/// even when `VERIYIELD_ALLOW_MAINNET` is set. The private key is read only
/// while broadcasting, from `VERIYIELD_TESTNET_PRIVATE_KEY`, and is never logged.
/// `PRIVATE_KEY` is not read.
///
/// A broadcast cannot warp. `VERIYIELD_KEEPER_PHASE=schedule` (the broadcast
/// default) deploys and schedules. After the timelock delay, set
/// `VERIYIELD_KEEPER` to that address and `VERIYIELD_KEEPER_PHASE=execute`.
/// `all` on a broadcast reverts: the two transactions have to be separate.
///
/// `VERIYIELD_MANIFEST` overrides the file the keeper binds to. Unset means
/// `deployments/base-sepolia.json`. A dry-run of v2 points it at
/// `deployments/base-sepolia.next.json` and does not replace the live file.
///
/// `VERIYIELD_KEEPER_PHASE=revoke` schedules `setAllocator(keeper, false)`.
/// A broadcast of that phase also requires `VERIYIELD_ROLLBACK=true`.
///
/// Schedule with `VERIYIELD_KEEPER` unset deploys a keeper. It reverts instead
/// when a grant from this script is already pending. Set `VERIYIELD_KEEPER` to
/// that address and use phase `execute`.
///
/// A dry-run that finds a keeper already enabled on the guard does not deploy
/// another one. It checks, on the fork, that the keeper is bound to this
/// manifest and that `allocators(keeper)` is true, logs `already-enabled`, and
/// returns that keeper. A broadcast still reverts with {KeeperAlreadyAllocator}
/// so a live enable is not skipped. Phase `confirm` repeats that check for one
/// address and reverts with {NotAllocator} when it fails.
contract EnableTestnetKeeper is Script {
    using stdJson for string;

    bytes32 public constant SALT = keccak256("veriyield.testnet.keeper.setAllocator");
    bytes32 public constant REVOKE_SALT = keccak256("veriyield.testnet.keeper.clearAllocator");

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BadPhase(string phase);
    error SplitBroadcast();
    error DelayPending(uint256 readyAt);
    error KeeperRequired();
    error UnexpectedDelay(uint256 delay);
    error RollbackRefused();
    error KeeperGrantPending(address keeper);
    error KeeperAlreadyAllocator(address keeper);
    error NotAllocator(address keeper);
    error TestnetKeyRequired();

    /// @dev Non-broadcast scan only. The first keeper already on the guard is kept.
    bool internal tolerateAlready;
    address internal alreadyKeeper;

    /// @dev Creates scanned on the proposer's account. The live proposer nonce is small.
    uint64 internal constant DEPLOY_SCAN = 128;

    function run() external returns (address keeper) {
        (bool broadcasting, VerifyLiveSepolia.Manifest memory live, address proposer) = _open();
        string memory phase = vm.envOr("VERIYIELD_KEEPER_PHASE", broadcasting ? string("schedule") : string("all"));
        return _runPhase(broadcasting, proposer, live, phase, vm.envOr("VERIYIELD_KEEPER", address(0)));
    }

    /// @notice {run} for a chosen phase and keeper. Zero deploys. Does not read
    /// `VERIYIELD_KEEPER` or `VERIYIELD_KEEPER_PHASE`, so a parallel test cannot
    /// change them.
    function runWith(string memory phase, address keeperIn) external returns (address keeper) {
        (bool broadcasting, VerifyLiveSepolia.Manifest memory live, address proposer) = _open();
        return _runPhase(broadcasting, proposer, live, phase, keeperIn);
    }

    function _open()
        internal
        returns (bool broadcasting, VerifyLiveSepolia.Manifest memory live, address proposer)
    {
        broadcasting = _broadcasting();
        uint256 chainId = vm.getChainId();
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        if (!broadcasting && chainId != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        chainId = vm.getChainId();
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        if (broadcasting && !ChainConfig.isTestnet(chainId)) revert WrongChain(chainId);
        if (broadcasting && !broadcastAllowed()) revert BroadcastRefused();
        live = targets();
        proposer = GuardianModule(live.guardianModule).OWNER_SAFE();
    }

    /// @dev Split from {run} so the phase branches do not share one stack frame.
    function _runPhase(
        bool broadcasting,
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        string memory phase,
        address keeperIn
    ) internal returns (address keeper) {
        bytes32 which = keccak256(bytes(phase));
        if (which == keccak256("confirm")) {
            keeper = _keeperOrEnv(keeperIn);
            _assertAlreadyEnabled(live, keeper);
            console2.log("already-enabled");
            console2.log(keeper);
            return keeper;
        }
        bool revoke = which == keccak256("revoke") || which == keccak256("revoke-execute");
        if (revoke && broadcasting && !rollbackAllowed()) revert RollbackRefused();

        if (which == keccak256("execute") || which == keccak256("revoke-execute")) {
            keeper = _keeperOrEnv(keeperIn);
            bytes memory data = revoke ? revokeCalldata(keeper) : grantCalldata(live.allocatorGuard, keeper);
            bytes32 salt = revoke ? REVOKE_SALT : SALT;
            executeStep(broadcasting, proposer, live, keeper, data, salt, !revoke);
            return keeper;
        }
        if (which == keccak256("revoke")) {
            keeper = _keeperOrEnv(keeperIn);
            bytes memory data = revokeCalldata(keeper);
            scheduleStep(broadcasting, proposer, live, keeper, data, REVOKE_SALT);
            if (!broadcasting) warpAndExecute(proposer, live, keeper, data, REVOKE_SALT, false);
            return keeper;
        }
        if (which != keccak256("schedule") && which != keccak256("all")) revert BadPhase(phase);
        if (which == keccak256("all") && broadcasting) revert SplitBroadcast();

        keeper = keeperIn;
        if (keeper == address(0)) {
            tolerateAlready = !broadcasting;
            alreadyKeeper = address(0);
            _refuseDuplicateKeeper(proposer, live);
            tolerateAlready = false;
            if (alreadyKeeper != address(0)) {
                _assertAlreadyEnabled(live, alreadyKeeper);
                console2.log("already-enabled");
                console2.log(alreadyKeeper);
                return alreadyKeeper;
            }
            keeper = deployKeeper(broadcasting, live);
        }
        bytes memory grant = grantCalldata(live.allocatorGuard, keeper);
        scheduleStep(broadcasting, proposer, live, keeper, grant, SALT);
        console2.log("keeper", keeper);
        console2.log("delay", TimelockController(payable(live.timelock72)).getMinDelay());

        if (which == keccak256("all")) {
            warpAndExecute(proposer, live, keeper, grant, SALT, true);
        }
    }

    /// @notice Explicit rollback go-ahead. A broadcast of `revoke` also needs {broadcastAllowed}.
    function rollbackAllowed() public view returns (bool) {
        return vm.envOr("VERIYIELD_ROLLBACK", false);
    }

    function revokeCalldata(address keeper) public pure returns (bytes memory) {
        return abi.encodeCall(AllocatorGuard.setAllocator, (keeper, false));
    }

    /// @notice Explicit go-ahead. `--broadcast` alone does not send.
    function broadcastAllowed() public view returns (bool) {
        return vm.envOr("VERIYIELD_ENABLE_KEEPER", false);
    }

    function allocatorCalldata(address keeper) public pure returns (bytes memory) {
        return abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper));
    }

    /// @dev Live v1/v2 guards still add with one-key `setAllocator`. Fresh guards
    /// revert `TwoKeyRequired` and need `proposeAllocator` plus `confirmAllocator`.
    function grantCalldata(address guard, address keeper) public view returns (bytes memory) {
        (bool ok,) = guard.staticcall(abi.encodeWithSignature("pendingAllocatorAdds(address)", keeper));
        if (ok) return abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper));
        return abi.encodeCall(AllocatorGuard.setAllocator, (keeper, true));
    }

    function operationId(address timelock, address guard, address keeper) public view returns (bytes32) {
        return TimelockController(payable(timelock)).hashOperation(guard, 0, grantCalldata(guard, keeper), bytes32(0), SALT);
    }

    function deployKeeper(bool broadcasting, VerifyLiveSepolia.Manifest memory live) public returns (address keeper) {
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        keeper = address(new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard));
        if (broadcasting) vm.stopBroadcast();
        console2.log("deployed", keeper);
    }

    function _requiredKeeper() internal view returns (address keeper) {
        keeper = vm.envOr("VERIYIELD_KEEPER", address(0));
        if (keeper == address(0)) revert KeeperRequired();
    }

    /// @dev `runWith` passes the keeper in. `run` passes the env value, which is
    /// zero when unset, and execute/revoke then read the env again.
    function _keeperOrEnv(address keeperIn) internal view returns (address keeper) {
        if (keeperIn != address(0)) return keeperIn;
        return _requiredKeeper();
    }

    function targets() public returns (VerifyLiveSepolia.Manifest memory live) {
        string memory path = vm.envOr("VERIYIELD_MANIFEST", SepoliaManifest.livePath());
        if (keccak256(bytes(path)) == keccak256(bytes(SepoliaManifest.livePath()))) {
            return new VerifyLiveSepolia().manifest();
        }
        string memory json = vm.readFile(path);
        live.vault = json.readAddress(".vault");
        live.strategy = json.readAddress(".strategy");
        live.reporter = json.readAddress(".reporter");
        live.allocatorGuard = json.readAddress(".allocatorGuard");
        live.guardianModule = json.readAddress(".guardianModule");
        live.guardian = json.readAddressOr(".guardian", address(0));
        live.timelock72 = json.readAddress(".timelock72");
        live.allocator = json.readAddressOr(".allocator", address(0));
    }

    function warpAndExecute(
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper,
        bytes memory data,
        bytes32 salt,
        bool wantAllocator
    ) public {
        uint256 delay = TimelockController(payable(live.timelock72)).getMinDelay();
        uint256 nowTs = vm.getBlockTimestamp();
        vm.warp(nowTs + delay);
        executeStep(false, proposer, live, keeper, data, salt, wantAllocator);
    }

    function scheduleStep(
        bool broadcasting,
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper,
        bytes memory data,
        bytes32 salt
    ) public {
        TimelockController tl = TimelockController(payable(live.timelock72));
        bytes32 id = tl.hashOperation(live.allocatorGuard, 0, data, bytes32(0), salt);
        if (tl.isOperation(id)) {
            console2.log("already scheduled");
            console2.log("readyAt", tl.getTimestamp(id));
            return;
        }
        uint256 delay = tl.getMinDelay();
        if (delay != TestnetConstants.DELAY) revert UnexpectedDelay(delay);
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        else vm.prank(proposer);
        tl.schedule(live.allocatorGuard, 0, data, bytes32(0), salt, delay);
        if (broadcasting) vm.stopBroadcast();
        console2.log("keeper", keeper);
        console2.log("scheduled", uint256(id));
        console2.log("readyAt", tl.getTimestamp(id));
    }

    function executeStep(
        bool broadcasting,
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper,
        bytes memory data,
        bytes32 salt,
        bool wantAllocator
    ) public {
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        if (guard.allocators(keeper) == wantAllocator) {
            console2.log(wantAllocator ? "already allocator" : "already not allocator");
            return;
        }
        TimelockController tl = TimelockController(payable(live.timelock72));
        bytes32 id = tl.hashOperation(live.allocatorGuard, 0, data, bytes32(0), salt);
        uint256 readyAt = tl.getTimestamp(id);
        uint256 nowTs = vm.getBlockTimestamp();
        if (readyAt == 0 || nowTs < readyAt) revert DelayPending(readyAt);
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        else vm.prank(proposer);
        tl.execute(live.allocatorGuard, 0, data, bytes32(0), salt);
        if (broadcasting) vm.stopBroadcast();
        if (wantAllocator && !guard.allocators(keeper)) {
            // Two-key add: the timelock proposed, the guardian confirms.
            // Live v1/v2 guards grant on execute and skip this branch.
            if (!broadcasting && live.guardian != address(0)) {
                vm.prank(live.guardian);
                guard.confirmAllocator(keeper);
            }
        }
        if (!broadcasting && guard.allocators(keeper) != wantAllocator) revert DelayPending(readyAt);
        console2.log(wantAllocator ? "allocator granted" : "allocator cleared", keeper);
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }

    /// @notice Reverts unless `VERIYIELD_TESTNET_PRIVATE_KEY` is set. Does not
    /// return or log the key. `PRIVATE_KEY` is ignored.
    function requireBroadcastKey() external view {
        _broadcastKey();
    }

    /// @dev Only `VERIYIELD_TESTNET_PRIVATE_KEY`. A generic `PRIVATE_KEY` is not a fallback.
    function _broadcastKey() internal view returns (uint256 key) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) revert TestnetKeyRequired();
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            if (named == 0) revert TestnetKeyRequired();
            return named;
        } catch {
            revert TestnetKeyRequired();
        }
    }

    /// @dev A second schedule with no `VERIYIELD_KEEPER` must not deploy another keeper.
    function _refuseDuplicateKeeper(address proposer, VerifyLiveSepolia.Manifest memory live) internal {
        _refuseRecorded(live);
        _refuseDeployedBy(proposer, live);
        address fromKey = _keyDeployer();
        if (fromKey != address(0) && fromKey != proposer) _refuseDeployedBy(fromKey, live);
    }

    function _refuseRecorded(VerifyLiveSepolia.Manifest memory live) internal {
        VmSafe.Log[] memory logs;
        try vm.getRecordedLogs() returns (VmSafe.Log[] memory found) {
            logs = found;
        } catch {
            return;
        }
        bytes32 scheduled = keccak256("CallScheduled(bytes32,uint256,address,uint256,bytes,bytes32,uint256)");
        bytes32 granted = keccak256("AllocatorSet(address,bool)");
        for (uint256 i = 0; i < logs.length; i++) {
            VmSafe.Log memory entry = logs[i];
            if (entry.topics.length == 0) continue;
            if (entry.emitter == live.timelock72 && entry.topics[0] == scheduled) {
                _refuseScheduledLog(live, entry);
            } else if (entry.emitter == live.allocatorGuard && entry.topics[0] == granted) {
                _refuseGrantedLog(live, entry);
            }
        }
    }

    function _refuseScheduledLog(VerifyLiveSepolia.Manifest memory live, VmSafe.Log memory entry) internal {
        if (entry.topics.length < 2) return;
        (address target,, bytes memory payload, bytes32 predecessor,) =
            abi.decode(entry.data, (address, uint256, bytes, bytes32, uint256));
        if (target != live.allocatorGuard) return;
        (bool grant, address who) = _asGrant(payload);
        if (!grant || who == address(0) || who == live.allocator) return;
        bytes32 id = TimelockController(payable(live.timelock72)).hashOperation(target, 0, payload, predecessor, SALT);
        if (entry.topics[1] != id) return;
        if (!TimelockController(payable(live.timelock72)).isOperationPending(id)) return;
        _revertPending(who);
    }

    function _refuseGrantedLog(VerifyLiveSepolia.Manifest memory live, VmSafe.Log memory entry) internal {
        if (entry.topics.length < 2 || entry.data.length < 32) return;
        if (!abi.decode(entry.data, (bool))) return;
        address who = address(uint160(uint256(entry.topics[1])));
        if (!_boundKeeper(who, live)) return;
        if (!AllocatorGuard(live.allocatorGuard).allocators(who)) return;
        _revertAllocator(who);
    }

    function _refuseDeployedBy(address deployer, VerifyLiveSepolia.Manifest memory live) internal {
        uint64 nonce = vm.getNonce(deployer);
        uint64 start = nonce > DEPLOY_SCAN ? nonce - DEPLOY_SCAN : 0;
        for (uint64 i = start; i < nonce; i++) {
            address created = vm.computeCreateAddress(deployer, i);
            if (!_boundKeeper(created, live)) continue;
            if (AllocatorGuard(live.allocatorGuard).allocators(created)) _revertAllocator(created);
            if (_grantPending(live, created)) _revertPending(created);
        }
    }

    function _keyDeployer() internal view returns (address) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) return address(0);
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            if (named == 0) return address(0);
            return vm.addr(named);
        } catch {
            return address(0);
        }
    }

    function _grantPending(VerifyLiveSepolia.Manifest memory live, address keeper) internal view returns (bool) {
        return TimelockController(payable(live.timelock72)).isOperationPending(
            operationId(live.timelock72, live.allocatorGuard, keeper)
        );
    }

    function _boundKeeper(address who, VerifyLiveSepolia.Manifest memory live) internal view returns (bool) {
        if (who == address(0) || who == live.allocator || who.code.length == 0) return false;
        if (!_returns(who, "vault()", live.vault)) return false;
        if (!_returns(who, "strategy()", live.strategy)) return false;
        return _returns(who, "guard()", live.allocatorGuard);
    }

    function _returns(address who, string memory sig, address expected) internal view returns (bool) {
        // The scan window can be any contract. A `vault()` that burns gas must not
        // take down the dry-run. A real keeper getter is a few hundred gas.
        (bool ok, bytes memory data) = who.staticcall{gas: 100_000}(abi.encodeWithSignature(sig));
        return ok && data.length >= 32 && abi.decode(data, (address)) == expected;
    }

    function _asGrant(bytes memory payload) internal pure returns (bool grant, address who) {
        if (payload.length < 36) return (false, address(0));
        bytes4 propose = AllocatorGuard.proposeAllocator.selector;
        bytes4 set = AllocatorGuard.setAllocator.selector;
        bool isPropose = payload[0] == propose[0] && payload[1] == propose[1] && payload[2] == propose[2] && payload[3] == propose[3];
        bool isSet = payload[0] == set[0] && payload[1] == set[1] && payload[2] == set[2] && payload[3] == set[3];
        if (!isPropose && !isSet) return (false, address(0));
        bytes memory args = new bytes(payload.length - 4);
        for (uint256 i = 0; i < args.length; i++) args[i] = payload[i + 4];
        if (isPropose) {
            who = abi.decode(args, (address));
            grant = who != address(0);
        } else {
            (who, grant) = abi.decode(args, (address, bool));
        }
    }

    function _revertPending(address keeper) internal {
        console2.log("refusing: keeper grant already pending; set VERIYIELD_KEEPER to this address and use phase execute");
        console2.log(keeper);
        revert KeeperGrantPending(keeper);
    }

    function _revertAllocator(address keeper) internal {
        if (tolerateAlready) {
            if (alreadyKeeper == address(0)) alreadyKeeper = keeper;
            return;
        }
        console2.log("refusing: guard already has a keeper allocator; set VERIYIELD_KEEPER instead of deploying another");
        console2.log(keeper);
        revert KeeperAlreadyAllocator(keeper);
    }

    /// @dev Already-enabled check. The keeper must be this manifest's keeper and
    /// an allocator on the guard of the fork the script is running on.
    function _assertAlreadyEnabled(VerifyLiveSepolia.Manifest memory live, address keeper) internal view {
        if (
            keeper == address(0) || !_boundKeeper(keeper, live)
                || !AllocatorGuard(live.allocatorGuard).allocators(keeper)
        ) revert NotAllocator(keeper);
    }
}
