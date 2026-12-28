// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {Reporter} from "../src/Reporter.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @notice Deploy a {TestnetKeeper} for the live Base Sepolia v2 vault and
/// grant it on v2 timelock 72.
///
/// Dry-run by default. `forge script` with no `--broadcast` forks Base Sepolia,
/// deploys a simulated keeper bound to v2, pranks the temporary SEC to schedule
/// `setAllocator`, warps the 60-second delay, pranks CL to execute, then calls
/// the keeper until idle sits on the 20% floor. Nothing is sent.
///
/// A broadcast also requires `VERIYIELD_ENABLE_V2_KEEPER=true`. Chain 8453
/// reverts. The private key is read only while broadcasting, from
/// `VERIYIELD_TESTNET_PRIVATE_KEY`, and is never logged. `PRIVATE_KEY` is not
/// read. The signer must be the temporary SEC or CL: they are the only
/// proposers and executors on v2 timelock 72. That broadcast needs Kevin's
/// explicit go-ahead. This file does not give it.
///
/// A broadcast cannot warp. `VERIYIELD_V2_KEEPER_PHASE=schedule` (the broadcast
/// default) deploys and schedules. After the delay, set `VERIYIELD_V2_KEEPER`
/// to that address and `VERIYIELD_V2_KEEPER_PHASE=execute`. `all` on a broadcast
/// reverts. The dry-run default is `all`.
///
/// Addresses are pinned to the v2 contracts read from Base Sepolia on
/// 2026-12-09. This script does not read or write `deployments/`. PR #97's
/// candidate manifest records the same contracts and leaves the v2 keeper
/// unset. That file is not an input here.
contract PrepareV2Keeper is Script {
    address public constant V2_VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;
    address public constant V2_STRATEGY = 0xF601913951B09889067BaDC2ebD582ec9366db46;
    address public constant V2_GUARD = 0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE;
    address public constant V2_REPORTER = 0x0d0eED81Ade020A29eB483D660D73162F5bA550f;
    address public constant V2_TL72 = 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2;
    address public constant V2_GUARDIAN_MODULE = 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD;

    /// @dev Temporary SEC. Proposer, executor, and canceller on v2 timelock 72.
    /// Guardian module `OWNER_SAFE`. Not a contract.
    address public constant SEC = 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2;
    /// @dev Temporary CL. Same timelock roles as {SEC}. Not a contract.
    address public constant CL = 0x76360B6e54132e35F009BA5C9467221093b33f75;

    address public constant V1_VAULT = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;
    address public constant V1_STRATEGY = 0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD;
    address public constant V1_GUARD = 0xc0ce57d45B5028fA982ddd9683069F5830b711E5;
    address public constant V1_KEEPER = 0x50fbcf3d2BF63C923b8f710A82AA919714B06513;

    /// @dev Idle USDC sitting in v2 on 2026-12-09, before shutdown. 6 decimals.
    /// The live tip later held 45 USDC idle after a 15 USDC allocate. The
    /// dry-run reads idle from the vault instead of requiring this constant.
    uint256 public constant IDLE_USDC = 60e6;
    /// @dev What the keeper can deploy from the pre-shutdown 60 USDC deposit.
    uint256 public constant STRATEGY_AFTER_FLOOR = 48e6;
    uint256 public constant OUTCOME_TOLERANCE = 1e6;

    bytes32 public constant SALT = keccak256("veriyield.testnet.v2.keeper.setAllocator");

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error SplitBroadcast();
    error BadPhase(string phase);
    error KeeperRequired();
    error KeeperBoundToV1(address keeper);
    error WrongBinding(address keeper);
    error NotProposer(address who);
    error OpenExecutor();
    error UnexpectedDelay(uint256 delay);
    error DelayPending(uint256 readyAt);
    error GrantFailed(address keeper);
    error UnexpectedIdle(uint256 idle);
    error UnexpectedDebt(uint256 debt);
    error UnexpectedStrategy(uint256 assets);
    error IdleUnchanged();
    error IdleRemains(uint256 idle);
    error StrategyNotAboutDeposit(uint256 strategyAssets, uint256 idle);
    error AssetsDropped(uint256 assets);
    error PriceDropped(uint256 beforePps, uint256 afterPps);
    error LiveSignerRefused(address signer);
    error TestnetKeyRequired();
    error VaultAlreadyShut();

    function run() external returns (address keeper) {
        return _run(_broadcasting());
    }

    /// @notice {run} with an explicit broadcast bit. Tests use this so they do
    /// not need `--broadcast`. `true` still reverts unless
    /// {broadcastAllowed} is set, and it never warps.
    function runAs(bool broadcasting) external returns (address keeper) {
        return _run(broadcasting);
    }

    /// @notice Explicit go-ahead. `--broadcast` alone does not send.
    function broadcastAllowed() public view returns (bool) {
        return vm.envOr("VERIYIELD_ENABLE_V2_KEEPER", false);
    }

    /// @notice Reverts when `keeper` is the v1 keeper or its immutables point at v1.
    /// A keeper whose vault, strategy, guard, and reporter are the v2 contracts passes.
    function requireV2Keeper(address keeper) public view {
        if (keeper == address(0) || keeper == V1_KEEPER) revert KeeperBoundToV1(keeper);
        TestnetKeeper bound = TestnetKeeper(payable(keeper));
        address vault_ = address(bound.vault());
        address strategy_ = address(bound.strategy());
        address guard_ = address(bound.guard());
        address reporter_ = address(bound.reporter());
        if (vault_ == V1_VAULT || strategy_ == V1_STRATEGY || guard_ == V1_GUARD) revert KeeperBoundToV1(keeper);
        if (vault_ != V2_VAULT || strategy_ != V2_STRATEGY || guard_ != V2_GUARD || reporter_ != V2_REPORTER) {
            revert WrongBinding(keeper);
        }
    }

    /// @notice Reverts unless `VERIYIELD_TESTNET_PRIVATE_KEY` is set. Does not
    /// return or log the key. `PRIVATE_KEY` is ignored.
    function requireBroadcastKey() external view {
        _broadcastKey();
    }

    function _run(bool broadcasting) internal returns (address keeper) {
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (broadcasting && !broadcastAllowed()) revert BroadcastRefused();

        string memory phase = vm.envOr("VERIYIELD_V2_KEEPER_PHASE", broadcasting ? string("schedule") : string("all"));
        bytes32 which = keccak256(bytes(phase));
        if (which == keccak256("all") && broadcasting) revert SplitBroadcast();
        if (which != keccak256("all") && which != keccak256("schedule") && which != keccak256("execute")) {
            revert BadPhase(phase);
        }

        if (!broadcasting && block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        if (broadcasting && !broadcastAllowed()) revert BroadcastRefused();

        _requireSigners();
        if (which == keccak256("execute")) {
            keeper = vm.envOr("VERIYIELD_V2_KEEPER", address(0));
            if (keeper == address(0)) revert KeeperRequired();
            requireV2Keeper(keeper);
            if (!broadcasting) _warpToReady(keeper);
            _execute(broadcasting, keeper);
            if (broadcasting) _pokeOnce(keeper);
            else _allocateToFloor(keeper);
            return keeper;
        }

        if (TestnetVault(V2_VAULT).isShutdown()) {
            console2.log("v2 vault already shut");
            console2.log("v2 idle", TestnetVault(V2_VAULT).totalIdle());
            console2.log("v2 debt", TestnetVault(V2_VAULT).totalDebt());
            revert VaultAlreadyShut();
        }
        _requireIdleDeposit();
        keeper = _deploy(broadcasting);
        _schedule(broadcasting, keeper);
        if (which == keccak256("all")) {
            _warpToReady(keeper);
            _execute(false, keeper);
            _allocateToFloor(keeper);
        }
    }

    function _requireSigners() internal view {
        if (GuardianModule(V2_GUARDIAN_MODULE).OWNER_SAFE() != SEC) revert NotProposer(SEC);
        TimelockController tl = TimelockController(payable(V2_TL72));
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert OpenExecutor();
        _requireProposer(tl, SEC);
        _requireProposer(tl, CL);
        if (tl.getMinDelay() != TestnetConstants.DELAY) revert UnexpectedDelay(tl.getMinDelay());
        console2.log("block", block.number);
        console2.log("timelock72", V2_TL72);
        console2.log("delay", tl.getMinDelay());
        console2.log("proposer SEC", SEC);
        console2.log("proposer CL", CL);
    }

    function _requireProposer(TimelockController tl, address who) internal view {
        if (!tl.hasRole(tl.PROPOSER_ROLE(), who) || !tl.hasRole(tl.EXECUTOR_ROLE(), who)) revert NotProposer(who);
    }

    function _requireIdleDeposit() internal view {
        TestnetVault vault = TestnetVault(V2_VAULT);
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(V2_STRATEGY);
        uint256 idle = vault.totalIdle();
        if (idle == 0) revert UnexpectedIdle(idle);
        console2.log("v2 idle live", idle);
        if (vault.totalDebt() != 0) revert UnexpectedDebt(vault.totalDebt());
        if (strategy.totalAssets() != 0) revert UnexpectedStrategy(strategy.totalAssets());
        if (TestnetKeeper(payable(V1_KEEPER)).vault() != TestnetVault(V1_VAULT)) revert KeeperBoundToV1(V1_KEEPER);
        if (TestnetKeeper(payable(V1_KEEPER)).guard() != AllocatorGuard(V1_GUARD)) revert KeeperBoundToV1(V1_KEEPER);
        if (AllocatorGuard(V2_GUARD).allocators(V1_KEEPER)) revert KeeperBoundToV1(V1_KEEPER);
        if (!AllocatorGuard(V1_GUARD).allocators(V1_KEEPER)) revert KeeperBoundToV1(V1_KEEPER);
        if (AllocatorGuard(V2_GUARD).VAULT() != V2_VAULT) revert WrongBinding(V2_GUARD);
        if (AllocatorGuard(V2_GUARD).TIMELOCK() != V2_TL72) revert WrongBinding(V2_TL72);
        if (Reporter(V2_REPORTER).VAULT() != V2_VAULT) revert WrongBinding(V2_REPORTER);
        console2.log("v2 idle", vault.totalIdle());
        console2.log("v2 debt", vault.totalDebt());
        console2.log("v2 pps", vault.pricePerShare());
        console2.log("v1 keeper is not a v2 allocator", V1_KEEPER);
    }

    function _deploy(bool broadcasting) internal returns (address keeper) {
        if (broadcasting) {
            _requireLiveSigner();
            vm.startBroadcast(_broadcastKey());
        }
        keeper = address(new TestnetKeeper(V2_VAULT, V2_STRATEGY, V2_REPORTER, V2_GUARD));
        if (broadcasting) vm.stopBroadcast();
        requireV2Keeper(keeper);
        console2.log("deployed", keeper);
        console2.log("keeper vault", address(TestnetKeeper(payable(keeper)).vault()));
    }

    function _schedule(bool broadcasting, address keeper) internal {
        TimelockController tl = TimelockController(payable(V2_TL72));
        bytes memory data = _grant(keeper);
        bytes32 id = tl.hashOperation(V2_GUARD, 0, data, bytes32(0), SALT);
        if (tl.isOperation(id)) {
            console2.log("already scheduled");
            console2.log("readyAt", tl.getTimestamp(id));
            return;
        }
        uint256 delay = tl.getMinDelay();
        if (delay != TestnetConstants.DELAY) revert UnexpectedDelay(delay);
        if (broadcasting) {
            _requireLiveSigner();
            vm.startBroadcast(_broadcastKey());
        } else {
            vm.prank(SEC);
        }
        tl.schedule(V2_GUARD, 0, data, bytes32(0), SALT, delay);
        if (broadcasting) vm.stopBroadcast();
        console2.log("scheduled by", broadcasting ? _liveSigner() : SEC);
        console2.log("readyAt", tl.getTimestamp(id));
    }

    function _warpToReady(address keeper) internal {
        TimelockController tl = TimelockController(payable(V2_TL72));
        uint256 readyAt = tl.getTimestamp(tl.hashOperation(V2_GUARD, 0, _grant(keeper), bytes32(0), SALT));
        if (readyAt == 0) revert DelayPending(0);
        if (block.timestamp < readyAt) vm.warp(readyAt);
    }

    function _execute(bool broadcasting, address keeper) internal {
        AllocatorGuard guard = AllocatorGuard(V2_GUARD);
        if (guard.allocators(keeper)) {
            console2.log("already allocator", keeper);
            return;
        }
        TimelockController tl = TimelockController(payable(V2_TL72));
        bytes memory data = _grant(keeper);
        bytes32 id = tl.hashOperation(V2_GUARD, 0, data, bytes32(0), SALT);
        uint256 readyAt = tl.getTimestamp(id);
        if (readyAt == 0 || block.timestamp < readyAt) revert DelayPending(readyAt);
        if (broadcasting) {
            _requireLiveSigner();
            vm.startBroadcast(_broadcastKey());
        } else {
            vm.prank(CL);
        }
        tl.execute(V2_GUARD, 0, data, bytes32(0), SALT);
        if (broadcasting) vm.stopBroadcast();
        if (!guard.allocators(keeper)) revert GrantFailed(keeper);
        console2.log("executed by", broadcasting ? _liveSigner() : CL);
        console2.log("allocator granted", keeper);
    }

    /// @dev One live poke. The 25% epoch cap means this does not reach the floor.
    /// The dry-run warps epochs in {_allocateToFloor}. Permissionless after the grant.
    function _pokeOnce(address keeper) internal {
        vm.startBroadcast(_broadcastKey());
        TestnetKeeper(payable(keeper)).poke();
        vm.stopBroadcast();
    }

    /// @dev Call the keeper across epochs until idle is on the 20% floor.
    /// `poke` reports when the 12h pace allows, then allocates. A report can
    /// book Aave index into the vault. It must not reduce price per share.
    function _allocateToFloor(address keeper) internal {
        TestnetVault vault = TestnetVault(V2_VAULT);
        uint256 ppsBefore = vault.pricePerShare();
        for (uint256 i = 0; i < 6; i++) {
            if (_onFloor(vault)) break;
            if (i > 0) vm.warp(block.timestamp + BaseConstants.EPOCH);
            (bool reported, bool allocated) = TestnetKeeper(payable(keeper)).poke();
            console2.log("step", i);
            console2.log("reported", reported);
            console2.log("allocated", allocated);
            console2.log("idle", vault.totalIdle());
            console2.log("debt", vault.totalDebt());
            console2.log("strategyAssets", TestnetDirectAaveStrategy(V2_STRATEGY).totalAssets());
            console2.log("pps", vault.pricePerShare());
        }
        _assertOutcome(TestnetKeeper(payable(keeper)), ppsBefore);
    }

    function _onFloor(TestnetVault vault) internal view returns (bool) {
        uint256 assets = vault.totalAssets();
        uint256 minIdle = (assets * AllocatorGuard(V2_GUARD).minIdleBps()) / BaseConstants.BPS;
        return vault.totalIdle() <= minIdle;
    }

    function _assertOutcome(TestnetKeeper keeper, uint256 ppsBefore) internal view {
        TestnetVault vault = TestnetVault(V2_VAULT);
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(V2_STRATEGY);
        if (address(keeper.vault()) != V2_VAULT) revert WrongBinding(address(keeper));
        if (!AllocatorGuard(V2_GUARD).allocators(address(keeper))) revert GrantFailed(address(keeper));
        if (AllocatorGuard(V2_GUARD).allocators(V1_KEEPER)) revert KeeperBoundToV1(V1_KEEPER);
        uint256 debt = vault.totalDebt();
        uint256 idle = vault.totalIdle();
        uint256 assets = vault.totalAssets();
        uint256 strategyAssets = strategy.totalAssets();
        uint256 ppsAfter = vault.pricePerShare();
        if (debt == 0) revert IdleUnchanged();
        if (assets == 0) revert AssetsDropped(assets);
        if (ppsAfter < ppsBefore) revert PriceDropped(ppsBefore, ppsAfter);
        uint256 minIdle = (assets * AllocatorGuard(V2_GUARD).minIdleBps()) / BaseConstants.BPS;
        if (strategyAssets + idle + OUTCOME_TOLERANCE < assets) {
            revert StrategyNotAboutDeposit(strategyAssets, idle);
        }
        if (strategyAssets > assets + OUTCOME_TOLERANCE) revert StrategyNotAboutDeposit(strategyAssets, idle);
        if (idle > minIdle + OUTCOME_TOLERANCE) revert IdleRemains(idle);
        console2.log("outcome debt", debt);
        console2.log("outcome idle", idle);
        console2.log("outcome strategy", strategyAssets);
        console2.log("outcome assets", assets);
        console2.log("outcome ppsBefore", ppsBefore);
        console2.log("outcome ppsAfter", ppsAfter);
    }

    function _grant(address keeper) internal pure returns (bytes memory) {
        return abi.encodeCall(AllocatorGuard.setAllocator, (keeper, true));
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }

    function _requireLiveSigner() internal view returns (address signer) {
        signer = _liveSigner();
        if (signer != SEC && signer != CL) revert LiveSignerRefused(signer);
    }

    function _liveSigner() internal view returns (address) {
        return vm.addr(_broadcastKey());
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
}
