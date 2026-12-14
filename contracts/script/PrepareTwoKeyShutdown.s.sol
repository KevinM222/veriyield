// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @notice Dry-run of `enableTwoKeyShutdown` on the live Base Sepolia v2 module.
///
/// Fork only. `forge script` with no broadcast flag impersonates `OWNER_SAFE`
/// with `vm.prank` and sends nothing. This file has no broadcast path and does
/// not read a private key. Chain 8453 reverts. A second run, once the switch
/// is already true, logs `already-enabled` and returns. It does not call
/// `enableTwoKeyShutdown` again (that call would revert `TwoKeyOn`).
///
/// The v1 module `0x1f4c…B1C` is not a target. Its owner is the deployer
/// `0x578e…13a5`. That address holds the migrated v2 shares and is used here
/// only as a withdrawer.
///
/// Addresses were read from Base Sepolia on 2026-12-09. This script does not
/// read or write `deployments/`.
contract PrepareTwoKeyShutdown is Script {
    using SafeERC20 for IERC20;

    address public constant MODULE = 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD;
    address public constant VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;
    address public constant HOOK = 0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7;
    address public constant GUARD = 0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE;
    address public constant TL48 = 0xf0039755b96FC96351C2C8e6637d0De0958fFeCa;
    address public constant TL72 = 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2;
    address public constant STRATEGY = 0xF601913951B09889067BaDC2ebD582ec9366db46;

    /// @dev Temporary SEC. `OWNER_SAFE` on the v2 module. An EOA, not a Safe.
    address public constant OWNER = 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2;
    address public constant GUARDIAN = 0xb1d573Af3cD813530858E675a977DC9D29E51d89;
    /// @dev Temporary CL. Proposer and executor on both v2 timelocks.
    address public constant CL = 0x76360B6e54132e35F009BA5C9467221093b33f75;

    /// @dev v1 module. Do not call `enableTwoKeyShutdown` here.
    address public constant V1_MODULE = 0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C;
    /// @dev v1 `OWNER_SAFE` and the v2 deployer. Also the holder of the 50 USDC
    /// migrated into v2. Not the signer of the v2 enable transaction.
    address public constant HOLDER = 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5;

    uint256 public constant MODULE_CODE_SIZE = 7532;
    uint256 public constant HOLDER_SHARES = 50e6;
    uint256 public constant BURN_SHARES = 10e6;
    uint256 public constant VAULT_ASSETS = 60e6;
    uint256 public constant ROUND_TRIP = 1e6;
    uint256 public constant CAP_RAISE = 1e6;

    bytes32 public constant RAISE_SALT = keccak256("veriyield.testnet.v2.twoKey.raiseCap");
    bytes32 public constant PARAMS_SALT = keccak256("veriyield.testnet.v2.twoKey.setParams");

    bool public alreadyEnabled;
    bool public didEnable;
    bool public postflightVaultOpen;
    bool public guardianAloneReverted;
    bool public depositsUnchanged;
    bool public withdrawsUnchanged;
    bool public looseningBlockedBefore;
    bool public raiseCapExecuted;
    bool public setParamsExecuted;
    bool public expiredProposalReverted;
    bool public shutdownConfirmedOnFork;
    uint256 public holderWithdrawn;
    uint256 public enabledAt;
    uint256 public capBefore;
    uint256 public capAfter;
    uint256 public minIdleBefore;
    uint256 public minIdleAfter;
    uint256 public postflightMaxDeposit;

    bytes internal raisePayload;
    bytes internal paramsPayload;
    uint256 internal epochBefore;
    uint256 internal cooldownBefore;
    uint256 internal capAbsBefore;
    uint256 internal capBpsBefore;
    bool internal approvedBefore;
    bool internal v1TwoKeyAtStart;

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error NoCode(uint256 size);
    error V1TargetRefused();
    error WrongOwner(address owner);
    error WrongGuardian(address guardian);
    error WrongVault(address vault);
    error WrongTimelock(address timelock);
    error WrongHook(address hook);
    error WrongGuard(address guard);
    error WrongDeployer(address deployer);
    error UnexpectedProfile();
    error NotClosed();
    error OwnerIsContract();
    error VaultAlreadyShut();
    error OpenProposal(uint256 expiry);
    error UnexpectedAssets(uint256 assets);
    error UnexpectedHolder(uint256 shares);
    error DepositsClosed(uint256 maxDeposit);
    error TwoKeyStillOff();
    error EnabledAtUnset(uint256 at);
    error VaultClosed();
    error DepositsChanged(uint256 beforeMax, uint256 afterMax);
    error WithdrawsChanged(uint256 beforeMax, uint256 afterMax);
    error RoundTripChanged();
    error NotProposer(address who);
    error OpenExecutor();
    error UnexpectedDelay(uint256 delay);
    error CannotLoosen();
    error DelayPending(uint256 readyAt);
    error RaiseFailed(uint256 cap);
    error ParamsFailed(uint256 minIdleBps);
    error BadExpiry(uint256 expiry);
    error ConfirmFailed();
    error WithdrawFailed(uint256 got);
    error CalldataDrift();
    error V1WasTouched();
    error RevertMismatch(bytes4 expected, bytes4 actual);

    function run() external returns (bool enabledNow) {
        return _run(_broadcasting());
    }

    /// @notice {run} with an explicit broadcast bit. Tests pass `true` so they
    /// do not need `--broadcast`. `true` always reverts. There is no send path.
    function runAs(bool broadcasting) external returns (bool enabledNow) {
        return _run(broadcasting);
    }

    /// @notice Calldata of the one live transaction. `cast calldata "enableTwoKeyShutdown()"`.
    function enableCalldata() public pure returns (bytes memory) {
        return abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ());
    }

    /// @notice The transaction `OWNER` would sign. This script does not send it.
    function liveTx() public pure returns (address from, address to, bytes memory data) {
        return (OWNER, MODULE, enableCalldata());
    }

    /// @notice Reverts when `module` is the v1 module. The pinned target is v2.
    function revertIfV1(address module) public pure {
        if (module == V1_MODULE) revert V1TargetRefused();
    }

    function _run(bool broadcasting) internal returns (bool enabledNow) {
        if (broadcasting) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        if (keccak256(enableCalldata()) != keccak256(hex"c7f1233c")) revert CalldataDrift();

        _identity();
        _logLiveTx();

        GuardianModule module = GuardianModule(MODULE);
        if (module.twoKeyShutdown()) {
            alreadyEnabled = true;
            enabledAt = module.twoKeyEnabledAt();
            console2.log("already-enabled");
            console2.log("twoKeyEnabledAt", enabledAt);
            return false;
        }

        _ready(module);
        _proveLooseningBlocked();
        _enable(module);
        _postflight(module);
        _loosen();
        _expiredProposal(module);
        _confirmAndWithdraw(module);
        if (GuardianModule(V1_MODULE).twoKeyShutdown() != v1TwoKeyAtStart) revert V1WasTouched();
        console2.log("v1 twoKey unchanged", V1_MODULE);
        _logSummary();
        return true;
    }

    function _identity() internal view {
        if (MODULE.code.length != MODULE_CODE_SIZE) revert NoCode(MODULE.code.length);
        revertIfV1(MODULE);
        if (OWNER == HOLDER) revert V1TargetRefused();
        GuardianModule module = GuardianModule(MODULE);
        if (module.OWNER_SAFE() != OWNER) revert WrongOwner(module.OWNER_SAFE());
        if (module.guardian() != GUARDIAN) revert WrongGuardian(module.guardian());
        if (module.VAULT() != VAULT) revert WrongVault(module.VAULT());
        if (module.TIMELOCK_48() != TL48) revert WrongTimelock(module.TIMELOCK_48());
        if (module.TIMELOCK_72() != TL72) revert WrongTimelock(module.TIMELOCK_72());
        if (module.hook() != HOOK) revert WrongHook(module.hook());
        if (module.DEPLOYER() != HOLDER) revert WrongDeployer(module.DEPLOYER());
        if (!module.testnetMode() || module.enforceSafeThreshold()) revert UnexpectedProfile();
        if (!module.closed()) revert NotClosed();
        if (module.requiresLooseningConfirm()) revert UnexpectedProfile();
        if (OWNER.code.length != 0 || GUARDIAN.code.length != 0) revert OwnerIsContract();
        if (HOOK.code.length == 0 || GUARD.code.length == 0 || VAULT.code.length == 0) revert NoCode(0);
        if (TL48.code.length == 0 || TL72.code.length == 0) revert NoCode(0);
        OracleDepositHook hook = OracleDepositHook(HOOK);
        if (hook.VAULT() != VAULT || hook.TIMELOCK() != TL48 || hook.GUARDIAN_MODULE() != MODULE) {
            revert WrongHook(HOOK);
        }
        AllocatorGuard guard = AllocatorGuard(GUARD);
        if (guard.VAULT() != VAULT || guard.TIMELOCK() != TL72 || guard.GUARDIAN_MODULE() != MODULE) {
            revert WrongGuard(GUARD);
        }
    }

    function _ready(GuardianModule module) internal {
        TestnetVault vault = TestnetVault(VAULT);
        if (vault.isShutdown()) revert VaultAlreadyShut();
        uint256 expiry = module.shutdownProposalExpiry();
        if (expiry != 0 && block.timestamp <= expiry) revert OpenProposal(expiry);
        if (module.shutdownAt() != 0 || module.shutdownConfirmed() || module.twoKeyEnabledAt() != 0) {
            revert VaultAlreadyShut();
        }
        if (vault.totalAssets() != VAULT_ASSETS || vault.totalIdle() != VAULT_ASSETS || vault.totalDebt() != 0) {
            revert UnexpectedAssets(vault.totalAssets());
        }
        if (vault.totalSupply() != VAULT_ASSETS) revert UnexpectedAssets(vault.totalSupply());
        if (vault.balanceOf(HOLDER) != HOLDER_SHARES) revert UnexpectedHolder(vault.balanceOf(HOLDER));
        if (vault.balanceOf(BaseConstants.BURN) != BURN_SHARES) revert UnexpectedHolder(vault.balanceOf(BaseConstants.BURN));
        if (IERC20(TestnetConstants.USDC).balanceOf(HOLDER) < ROUND_TRIP) revert UnexpectedHolder(0);
        uint256 room = vault.maxDeposit(HOLDER);
        if (room == 0) revert DepositsClosed(0);
        v1TwoKeyAtStart = GuardianModule(V1_MODULE).twoKeyShutdown();
        console2.log("block", block.number);
        console2.log("module", MODULE);
        console2.log("owner", OWNER);
        console2.log("owner code size", OWNER.code.length);
        console2.log("guardian", GUARDIAN);
        console2.log("twoKeyShutdown", module.twoKeyShutdown());
        console2.log("vault shutdown", vault.isShutdown());
        console2.log("proposal expiry", expiry);
        console2.log("holder shares", vault.balanceOf(HOLDER));
        console2.log("maxDeposit", room);
    }

    function _proveLooseningBlocked() internal {
        AllocatorGuard guard = AllocatorGuard(GUARD);
        (approvedBefore, capAbsBefore, capBpsBefore) = _liveConfig(GUARD, STRATEGY);
        epochBefore = guard.epochMoveBps();
        cooldownBefore = guard.cooldown();
        minIdleBefore = guard.minIdleBps();
        if (minIdleBefore == 0 || !approvedBefore) revert CannotLoosen();
        capBefore = OracleDepositHook(HOOK).cap();
        raisePayload = abi.encodeCall(OracleDepositHook.raiseCap, (capBefore + CAP_RAISE));
        paramsPayload = abi.encodeCall(
            AllocatorGuard.setParams,
            (
                AllocatorGuard.Params({
                    strategy: STRATEGY,
                    approved: approvedBefore,
                    capAbs: capAbsBefore,
                    capBps: capBpsBefore,
                    epochMoveBps: epochBefore,
                    cooldown: cooldownBefore,
                    minIdleBps: minIdleBefore - 1
                })
            )
        );
        _requireRevert(TL48, HOOK, raisePayload, OracleDepositHook.TwoKeyRequired.selector);
        _requireRevert(TL72, GUARD, paramsPayload, AllocatorGuard.TwoKeyRequired.selector);
        looseningBlockedBefore = true;
        console2.log("raiseCap blocked TwoKeyRequired");
        console2.log("setParams blocked TwoKeyRequired");
        console2.log("requiresLooseningConfirm", GuardianModule(MODULE).requiresLooseningConfirm());
    }

    function _enable(GuardianModule module) internal {
        vm.prank(OWNER);
        module.enableTwoKeyShutdown();
        didEnable = true;
        enabledAt = module.twoKeyEnabledAt();
        console2.log("enabled by", OWNER);
        console2.log("twoKeyEnabledAt", enabledAt);
    }

    function _postflight(GuardianModule module) internal {
        if (!module.twoKeyShutdown()) revert TwoKeyStillOff();
        if (enabledAt == 0 || enabledAt != block.timestamp) revert EnabledAtUnset(enabledAt);
        TestnetVault vault = TestnetVault(VAULT);
        if (vault.isShutdown()) revert VaultClosed();
        _requireRevert(GUARDIAN, MODULE, abi.encodeCall(GuardianModule.shutdownVault, ()), GuardianModule.TwoKeyOn.selector);
        guardianAloneReverted = true;
        if (vault.isShutdown() || module.shutdownAt() != 0) revert VaultClosed();
        postflightVaultOpen = true;
        console2.log("guardian shutdownVault reverts TwoKeyOn");
        console2.log("vault still open", !vault.isShutdown());
        _roundTrip(vault);
    }

    function _roundTrip(TestnetVault vault) internal {
        IERC20 usdc = IERC20(TestnetConstants.USDC);
        uint256 assets = vault.totalAssets();
        uint256 idle = vault.totalIdle();
        uint256 debt = vault.totalDebt();
        uint256 supply = vault.totalSupply();
        uint256 shares = vault.balanceOf(HOLDER);
        uint256 cash = usdc.balanceOf(HOLDER);
        uint256 maxDep = vault.maxDeposit(HOLDER);
        uint256 maxW = vault.maxWithdraw(HOLDER);
        if (maxDep == 0) revert DepositsClosed(0);
        postflightMaxDeposit = maxDep;

        vm.startPrank(HOLDER);
        usdc.forceApprove(VAULT, ROUND_TRIP);
        vault.deposit(ROUND_TRIP, HOLDER);
        vault.withdraw(ROUND_TRIP, HOLDER, HOLDER);
        vm.stopPrank();

        if (
            vault.totalAssets() != assets || vault.totalIdle() != idle || vault.totalDebt() != debt
                || vault.totalSupply() != supply || vault.balanceOf(HOLDER) != shares || usdc.balanceOf(HOLDER) != cash
        ) revert RoundTripChanged();
        if (vault.maxDeposit(HOLDER) != maxDep) revert DepositsChanged(maxDep, vault.maxDeposit(HOLDER));
        if (vault.maxWithdraw(HOLDER) != maxW) revert WithdrawsChanged(maxW, vault.maxWithdraw(HOLDER));
        if (vault.isShutdown()) revert VaultClosed();
        depositsUnchanged = true;
        withdrawsUnchanged = true;
        console2.log("deposit and withdraw round trip", ROUND_TRIP);
        console2.log("maxDeposit unchanged", maxDep);
        console2.log("maxWithdraw unchanged", maxW);
    }

    function _loosen() internal {
        _requireRoles(TimelockController(payable(TL48)));
        _requireRoles(TimelockController(payable(TL72)));
        console2.log("after two-key, TL48 raiseCap and TL72 loosening setParams are possible");
        console2.log("testnet profile does not need confirmOperation");
        console2.log("delay", TestnetConstants.DELAY);
        _scheduleAndExecute(TL48, HOOK, raisePayload, RAISE_SALT);
        capAfter = OracleDepositHook(HOOK).cap();
        if (capAfter != capBefore + CAP_RAISE) revert RaiseFailed(capAfter);
        raiseCapExecuted = true;
        console2.log("raiseCap", capBefore);
        console2.log("raiseCap after", capAfter);

        _scheduleAndExecute(TL72, GUARD, paramsPayload, PARAMS_SALT);
        AllocatorGuard guard = AllocatorGuard(GUARD);
        minIdleAfter = guard.minIdleBps();
        if (minIdleAfter != minIdleBefore - 1) revert ParamsFailed(minIdleAfter);
        if (guard.epochMoveBps() != epochBefore || guard.cooldown() != cooldownBefore) revert ParamsFailed(minIdleAfter);
        (bool approved, uint256 capAbs, uint256 capBps) = _liveConfig(GUARD, STRATEGY);
        if (!approved || capAbs != capAbsBefore || capBps != capBpsBefore) revert ParamsFailed(minIdleAfter);
        setParamsExecuted = true;
        console2.log("minIdleBps", minIdleBefore);
        console2.log("minIdleBps after", minIdleAfter);
    }

    function _expiredProposal(GuardianModule module) internal {
        vm.prank(GUARDIAN);
        module.proposeShutdown();
        uint256 expiry = module.shutdownProposalExpiry();
        if (expiry != block.timestamp + BaseConstants.SHUTDOWN_TTL) revert BadExpiry(expiry);
        console2.log("proposal expiry", expiry);
        vm.warp(expiry + 1);
        _requireRevert(OWNER, MODULE, abi.encodeCall(GuardianModule.confirmShutdown, ()), GuardianModule.NoProposal.selector);
        if (TestnetVault(VAULT).isShutdown()) revert VaultClosed();
        expiredProposalReverted = true;
        console2.log("expired proposal reverts NoProposal");
    }

    function _confirmAndWithdraw(GuardianModule module) internal {
        vm.prank(GUARDIAN);
        module.proposeShutdown();
        uint256 expiry = module.shutdownProposalExpiry();
        if (expiry < block.timestamp) revert BadExpiry(expiry);
        vm.prank(OWNER);
        module.confirmShutdown();
        TestnetVault vault = TestnetVault(VAULT);
        if (!vault.isShutdown() || !module.shutdownConfirmed() || module.shutdownAt() == 0) revert ConfirmFailed();
        if (vault.maxDeposit(HOLDER) != 0) revert ConfirmFailed();
        shutdownConfirmedOnFork = true;
        console2.log("confirmShutdown by", OWNER);
        console2.log("vault shutdown", vault.isShutdown());

        IERC20 usdc = IERC20(TestnetConstants.USDC);
        uint256 beforeUsdc = usdc.balanceOf(HOLDER);
        uint256 beforeShares = vault.balanceOf(HOLDER);
        vm.prank(HOLDER);
        uint256 burned = vault.withdraw(ROUND_TRIP, HOLDER, HOLDER);
        uint256 got = usdc.balanceOf(HOLDER) - beforeUsdc;
        if (got != ROUND_TRIP || burned != ROUND_TRIP) revert WithdrawFailed(got);
        if (vault.balanceOf(HOLDER) != beforeShares - ROUND_TRIP) revert WithdrawFailed(got);
        holderWithdrawn = got;
        console2.log("holder", HOLDER);
        console2.log("holder withdrew after shutdown", got);
        console2.log("holder is not the enable signer");
    }

    function _scheduleAndExecute(address timelock, address target, bytes memory data, bytes32 salt) internal {
        TimelockController tl = TimelockController(payable(timelock));
        uint256 delay = tl.getMinDelay();
        bytes32 id = tl.hashOperation(target, 0, data, bytes32(0), salt);
        if (!tl.isOperation(id)) {
            vm.prank(OWNER);
            tl.schedule(target, 0, data, bytes32(0), salt, delay);
            console2.log("scheduled by", OWNER);
            console2.log("timelock", timelock);
        }
        uint256 readyAt = tl.getTimestamp(id);
        if (readyAt <= 1) revert DelayPending(readyAt);
        if (block.timestamp < readyAt) vm.warp(readyAt);
        vm.prank(CL);
        tl.execute(target, 0, data, bytes32(0), salt);
        console2.log("executed by", CL);
    }

    function _requireRoles(TimelockController tl) internal view {
        if (tl.getMinDelay() != TestnetConstants.DELAY) revert UnexpectedDelay(tl.getMinDelay());
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert OpenExecutor();
        _requireRole(tl, OWNER);
        _requireRole(tl, CL);
    }

    function _requireRole(TimelockController tl, address who) internal view {
        if (!tl.hasRole(tl.PROPOSER_ROLE(), who) || !tl.hasRole(tl.EXECUTOR_ROLE(), who)) revert NotProposer(who);
    }

    function _requireRevert(address caller, address target, bytes memory data, bytes4 want) internal {
        vm.prank(caller);
        (bool ok, bytes memory ret) = target.call(data);
        if (ok) revert RevertMismatch(want, bytes4(0));
        bytes4 got = _selector(ret);
        if (got != want) revert RevertMismatch(want, got);
    }

    function _selector(bytes memory data) internal pure returns (bytes4 sel) {
        if (data.length < 4) return bytes4(0);
        assembly {
            sel := mload(add(data, 32))
        }
    }

    function _logLiveTx() internal pure {
        console2.log("live tx from", OWNER);
        console2.log("live tx to", MODULE);
        console2.log("live tx value 0");
        console2.log("live tx data 0xc7f1233c");
        console2.log("cast calldata enableTwoKeyShutdown()");
    }

    function _logSummary() internal view {
        console2.log("--- summary ---");
        console2.log("summary twoKeyShutdown", GuardianModule(MODULE).twoKeyShutdown());
        console2.log("summary twoKeyEnabledAt", enabledAt);
        console2.log("summary vaultOpenAfterEnable", postflightVaultOpen);
        console2.log("summary guardianShutdownReverted", guardianAloneReverted);
        console2.log("summary depositsUnchanged", depositsUnchanged);
        console2.log("summary withdrawsUnchanged", withdrawsUnchanged);
        console2.log("summary capBefore", capBefore);
        console2.log("summary capAfter", capAfter);
        console2.log("summary minIdleBefore", minIdleBefore);
        console2.log("summary minIdleAfter", minIdleAfter);
        console2.log("summary expiredReverted", expiredProposalReverted);
        console2.log("summary confirmShutdown", shutdownConfirmedOnFork);
        console2.log("summary holderWithdrawn", holderWithdrawn);
        console2.log("summary no broadcast");
    }

    /// @dev Live `configs` returns three words. A newer guard appends maxLossBps.
    /// The first three fields are what this rehearsal compares.
    function _liveConfig(address guard, address strategy)
        internal
        view
        returns (bool approved, uint256 capAbs, uint256 capBps)
    {
        (bool ok, bytes memory data) = guard.staticcall(abi.encodeWithSignature("configs(address)", strategy));
        if (!ok || data.length < 96) revert CannotLoosen();
        (approved, capAbs, capBps) = abi.decode(data, (bool, uint256, uint256));
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
