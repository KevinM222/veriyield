// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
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
contract EnableTestnetKeeper is Script {
    bytes32 public constant SALT = keccak256("veriyield.testnet.keeper.setAllocator");

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BadPhase(string phase);
    error SplitBroadcast();
    error DelayPending(uint256 readyAt);
    error KeeperRequired();
    error UnexpectedDelay(uint256 delay);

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

        VerifyLiveSepolia.Manifest memory live = new VerifyLiveSepolia().manifest();
        address proposer = GuardianModule(live.guardianModule).OWNER_SAFE();
        string memory phase = vm.envOr("VERIYIELD_KEEPER_PHASE", broadcasting ? string("schedule") : string("all"));
        bytes32 which = keccak256(bytes(phase));

        if (which == keccak256("execute")) {
            keeper = vm.envOr("VERIYIELD_KEEPER", address(0));
            if (keeper == address(0)) revert KeeperRequired();
            _execute(broadcasting, proposer, live, keeper);
            return keeper;
        }
        if (which != keccak256("schedule") && which != keccak256("all")) revert BadPhase(phase);
        if (which == keccak256("all") && broadcasting) revert SplitBroadcast();

        keeper = vm.envOr("VERIYIELD_KEEPER", address(0));
        if (keeper == address(0)) keeper = _deploy(broadcasting, live);
        _schedule(broadcasting, proposer, live, keeper);
        console2.log("keeper", keeper);
        console2.log("delay", TimelockController(payable(live.timelock72)).getMinDelay());

        if (which == keccak256("all")) {
            uint256 delay = TimelockController(payable(live.timelock72)).getMinDelay();
            uint256 nowTs = vm.getBlockTimestamp();
            vm.warp(nowTs + delay);
            _execute(false, proposer, live, keeper);
        }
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

    function _deploy(bool broadcasting, VerifyLiveSepolia.Manifest memory live) internal returns (address keeper) {
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        keeper = address(new TestnetKeeper(live.vault, live.strategy, live.reporter, live.allocatorGuard));
        if (broadcasting) vm.stopBroadcast();
        console2.log("deployed", keeper);
    }

    function _schedule(
        bool broadcasting,
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper
    ) internal {
        TimelockController tl = TimelockController(payable(live.timelock72));
        bytes memory data = allocatorCalldata(keeper);
        bytes32 id = tl.hashOperation(live.allocatorGuard, 0, data, bytes32(0), SALT);
        if (tl.isOperation(id)) {
            console2.log("already scheduled");
            console2.log("readyAt", tl.getTimestamp(id));
            return;
        }
        uint256 delay = tl.getMinDelay();
        if (delay != TestnetConstants.DELAY) revert UnexpectedDelay(delay);
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        else vm.prank(proposer);
        tl.schedule(live.allocatorGuard, 0, data, bytes32(0), SALT, delay);
        if (broadcasting) vm.stopBroadcast();
        console2.log("scheduled", uint256(id));
        console2.log("readyAt", tl.getTimestamp(id));
    }

    function _execute(
        bool broadcasting,
        address proposer,
        VerifyLiveSepolia.Manifest memory live,
        address keeper
    ) internal {
        AllocatorGuard guard = AllocatorGuard(live.allocatorGuard);
        if (guard.allocators(keeper)) {
            console2.log("already allocator");
            return;
        }
        TimelockController tl = TimelockController(payable(live.timelock72));
        bytes memory data = allocatorCalldata(keeper);
        bytes32 id = tl.hashOperation(live.allocatorGuard, 0, data, bytes32(0), SALT);
        uint256 readyAt = tl.getTimestamp(id);
        if (readyAt == 0 || block.timestamp < readyAt) revert DelayPending(readyAt);
        if (broadcasting) vm.startBroadcast(_broadcastKey());
        else vm.prank(proposer);
        tl.execute(live.allocatorGuard, 0, data, bytes32(0), SALT);
        if (broadcasting) vm.stopBroadcast();
        if (!guard.allocators(keeper)) revert DelayPending(readyAt);
        console2.log("allocator granted", keeper);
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
