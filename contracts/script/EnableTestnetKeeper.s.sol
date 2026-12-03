// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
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
/// while broadcasting, from `VERIYIELD_TESTNET_PRIVATE_KEY` or `PRIVATE_KEY`,
/// and is never logged.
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

    function run() external returns (address keeper) {
        bool broadcasting = _broadcasting();
        uint256 chainId = vm.getChainId();
        if (chainId == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (!broadcasting && chainId != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        chainId = vm.getChainId();
        if (chainId == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (broadcasting && chainId != TestnetConstants.CHAIN_ID) revert WrongChain(chainId);
        if (broadcasting && !broadcastAllowed()) revert BroadcastRefused();

        VerifyLiveSepolia.Manifest memory live = this.targets();
        address proposer = GuardianModule(live.guardianModule).OWNER_SAFE();
        string memory phase = vm.envOr("VERIYIELD_KEEPER_PHASE", broadcasting ? string("schedule") : string("all"));
        bytes32 which = keccak256(bytes(phase));
        bool revoke = which == keccak256("revoke") || which == keccak256("revoke-execute");
        if (revoke && broadcasting && !rollbackAllowed()) revert RollbackRefused();

        if (which == keccak256("execute") || which == keccak256("revoke-execute")) {
            keeper = _requiredKeeper();
            this.executeStep(broadcasting, proposer, live, keeper, revoke ? revokeCalldata(keeper) : allocatorCalldata(keeper), revoke ? REVOKE_SALT : SALT, !revoke);
            return keeper;
        }
        if (which == keccak256("revoke")) {
            keeper = _requiredKeeper();
            this.scheduleStep(broadcasting, proposer, live, keeper, revokeCalldata(keeper), REVOKE_SALT);
            if (!broadcasting) this.warpAndExecute(proposer, live, keeper, revokeCalldata(keeper), REVOKE_SALT, false);
            return keeper;
        }
        if (which != keccak256("schedule") && which != keccak256("all")) revert BadPhase(phase);
        if (which == keccak256("all") && broadcasting) revert SplitBroadcast();

        keeper = vm.envOr("VERIYIELD_KEEPER", address(0));
        if (keeper == address(0)) keeper = this.deployKeeper(broadcasting, live);
        this.scheduleStep(broadcasting, proposer, live, keeper, allocatorCalldata(keeper), SALT);
        console2.log("keeper", keeper);
        console2.log("delay", TimelockController(payable(live.timelock72)).getMinDelay());

        if (which == keccak256("all")) {
            this.warpAndExecute(proposer, live, keeper, allocatorCalldata(keeper), SALT, true);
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
        return abi.encodeCall(AllocatorGuard.setAllocator, (keeper, true));
    }

    function operationId(address timelock, address guard, address keeper) public pure returns (bytes32) {
        return TimelockController(payable(timelock)).hashOperation(guard, 0, allocatorCalldata(keeper), bytes32(0), SALT);
    }

    function deployKeeper(bool broadcasting, VerifyLiveSepolia.Manifest memory live) external returns (address keeper) {
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        keeper = address(new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard));
        if (broadcasting) vm.stopBroadcast();
        console2.log("deployed", keeper);
    }

    function _requiredKeeper() internal view returns (address keeper) {
        keeper = vm.envOr("VERIYIELD_KEEPER", address(0));
        if (keeper == address(0)) revert KeeperRequired();
    }

    function targets() external returns (VerifyLiveSepolia.Manifest memory live) {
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
        live.timelock72 = json.readAddress(".timelock72");
    }

    function warpAndExecute(
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper,
        bytes memory data,
        bytes32 salt,
        bool wantAllocator
    ) external {
        uint256 delay = TimelockController(payable(live.timelock72)).getMinDelay();
        uint256 nowTs = vm.getBlockTimestamp();
        vm.warp(nowTs + delay);
        this.executeStep(false, proposer, live, keeper, data, salt, wantAllocator);
    }

    function scheduleStep(
        bool broadcasting,
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper,
        bytes memory data,
        bytes32 salt
    ) external {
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
    ) external {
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
        if (guard.allocators(keeper) != wantAllocator) revert DelayPending(readyAt);
        console2.log(wantAllocator ? "allocator granted" : "allocator cleared", keeper);
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }

    /// @dev Named key wins when both are set. Absent name falls through to PRIVATE_KEY.
    /// Called only from a broadcast path.
    function _broadcastKey() internal view returns (uint256 key) {
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            return named;
        } catch {}
        return vm.envUint("PRIVATE_KEY");
    }
}
