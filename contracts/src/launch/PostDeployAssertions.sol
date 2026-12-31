// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {VeriYieldTimelock} from "../VeriYieldTimelock.sol";
import {SafeThreshold} from "../libraries/SafeThreshold.sol";

import {IYearnVault} from "../interfaces/IYearnVault.sol";
import {IStrategyControl} from "../interfaces/IStrategyControl.sol";
import {BaseConstants} from "../libraries/BaseConstants.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";
import {YearnV311} from "./YearnV311.sol";
import {IYearnVaultFactory} from "../interfaces/IYearnVault.sol";
import {VaultRoles} from "../libraries/VaultRoles.sol";
import {OracleDepositHook} from "../OracleDepositHook.sol";
import {GuardianModule} from "../GuardianModule.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {VeriYieldRoleManager} from "../VeriYieldRoleManager.sol";
import {StrategyManagerLock} from "../StrategyManagerLock.sol";
import {Reporter} from "../Reporter.sol";

/// @notice Reverts unless the deployed system matches spec section 8 and the
/// post-deploy checklist in section 11. Used by the launch contract and by
/// script/AssertPostDeploy.s.sol.
contract PostDeployAssertions {
    error AssertionFailed(string what);

    struct System {
        address launch;
        address ownerSafe;
        address guardian;
        address allocator;
        address vault;
        address strategy;
        address lock;
        address roleManager;
        address hook;
        address guard;
        address guardianModule;
        address reporter;
        address timelock48;
        address timelock72;
        uint16 expectedPerformanceFee;
        uint256 expectedMinIdle;
        uint256 expectedMinIdleBps;
    }

    function assertAll(System memory s) external view {
        _assertVault(s);
        _assertStrategy(s);
        _assertRoles(s);
        _assertModules(s);
        _assertTimelock(s.timelock48, BaseConstants.TIMELOCK_48_MIN_DELAY, s);
        _assertTimelock(s.timelock72, BaseConstants.TIMELOCK_72_MIN_DELAY, s);
    }

    function _assertVault(System memory s) internal view {
        IYearnVault vault = IYearnVault(s.vault);
        ChainConfig.Config memory chain = ChainConfig.current();
        _eq(vault.FACTORY(), chain.vaultFactory, "factory");
        if (keccak256(bytes(vault.apiVersion())) != keccak256("3.1.1")) revert AssertionFailed("api");
        if (chain.vaultFactory != YearnV311.FACTORY) revert AssertionFailed("factory address");
        if (chain.tokenizedStrategy != YearnV311.TOKENIZED_STRATEGY) revert AssertionFailed("tokenized strategy");
        if (chain.vaultFactory.codehash != YearnV311.FACTORY_CODEHASH) revert AssertionFailed("factory code");
        if (keccak256(bytes(IYearnVaultFactory(chain.vaultFactory).apiVersion())) != keccak256("3.1.1")) {
            revert AssertionFailed("factory api");
        }
        if (IYearnVaultFactory(chain.vaultFactory).vault_original() != YearnV311.VAULT_ORIGINAL) {
            revert AssertionFailed("vault original");
        }
        if (chain.tokenizedStrategy.codehash != YearnV311.STRATEGY_CODEHASH) revert AssertionFailed("strategy code");
        if (YearnV311.VAULT_ORIGINAL.codehash != YearnV311.ORIGINAL_CODEHASH) revert AssertionFailed("original code");
        _eq(vault.asset(), chain.usdc, "asset");
        if (keccak256(bytes(vault.name())) != keccak256(bytes(BaseConstants.VAULT_NAME))) {
            revert AssertionFailed("name");
        }
        if (keccak256(bytes(vault.symbol())) != keccak256(bytes(BaseConstants.VAULT_SYMBOL))) {
            revert AssertionFailed("symbol");
        }
        _eq(vault.role_manager(), s.roleManager, "role manager");
        _eq(vault.future_role_manager(), address(0), "future role manager");
        _eq(vault.accountant(), address(0), "accountant");
        _eq(vault.withdraw_hook(), address(0), "withdraw hook");
        _eq(vault.transfer_hook(), address(0), "transfer hook");
        _eq(vault.deposit_hook(), s.hook, "deposit hook");
        _eq(vault.deposit_limit(), type(uint256).max, "deposit limit");
        if (!vault.use_default_queue()) revert AssertionFailed("default queue flag");
        if (vault.auto_allocate()) revert AssertionFailed("auto allocate");
        _eq(vault.minimum_total_idle(), s.expectedMinIdle, "min idle");
        _eq(vault.profitMaxUnlockTime(), BaseConstants.PROFIT_UNLOCK, "profit unlock");
        if (vault.isShutdown() || vault.isPaused()) revert AssertionFailed("vault halted");
        address[] memory queue = vault.get_default_queue();
        if (queue.length != 1 || queue[0] != s.strategy) revert AssertionFailed("queue");
        IYearnVault.StrategyParams memory params = vault.strategies(s.strategy);
        if (params.activation == 0) revert AssertionFailed("strategy inactive");
        _eq(params.max_debt, BaseConstants.AAVE_CAP_ABS, "max debt");
        _eq(params.current_debt, 0, "debt before allocation");
        if (vault.balanceOf(BaseConstants.BURN) == 0) revert AssertionFailed("seed");
        _eq(vault.roles(s.launch), 0, "launch roles");
    }

    function _assertStrategy(System memory s) internal view {
        IStrategyControl strategy = IStrategyControl(s.strategy);
        _eq(strategy.asset(), ChainConfig.current().usdc, "strategy asset");
        _eq(strategy.management(), s.lock, "management");
        _eq(strategy.pendingManagement(), address(0), "pending management");
        _eq(strategy.keeper(), s.reporter, "keeper");
        _eq(strategy.emergencyAdmin(), s.guardianModule, "emergency admin");
        if (s.expectedPerformanceFee > BaseConstants.MAX_PERFORMANCE_FEE_BPS) {
            revert AssertionFailed("performance fee range");
        }
        _eq(uint256(strategy.performanceFee()), s.expectedPerformanceFee, "performance fee");
        _eq(strategy.performanceFeeRecipient(), s.ownerSafe, "fee recipient");
        if (s.ownerSafe.code.length == 0) revert AssertionFailed("fee recipient code");
        if (!SafeThreshold.atLeastTwo(s.ownerSafe)) revert AssertionFailed("fee recipient threshold");
        _eq(strategy.profitMaxUnlockTime(), 0, "strategy unlock");
        if (strategy.isShutdown()) revert AssertionFailed("strategy shutdown");
    }

    function _assertRoles(System memory s) internal view {
        IYearnVault vault = IYearnVault(s.vault);
        _eq(vault.roles(s.timelock72), VaultRoles.TL72_ROLES, "tl72 roles");
        _eq(vault.roles(s.timelock48), VaultRoles.TL48_ROLES, "tl48 roles");
        _eq(vault.roles(s.guard), VaultRoles.ALLOCATOR_ROLES, "allocator roles");
        _eq(vault.roles(s.reporter), VaultRoles.REPORTER_ROLES, "reporter roles");
        _eq(vault.roles(s.guardianModule), VaultRoles.GUARDIAN_ROLES, "guardian roles");
        _eq(vault.roles(s.ownerSafe), 0, "owner has no vault role");
        _eq(vault.roles(s.guardian), 0, "guardian has no vault role");
        _eq(VaultRoles.SPEC_NAMED_TL72, 7303, "spec named tl72");
        _eq(VaultRoles.TL72_ROLES, 3207, "granted tl72 mask");
        _eq(VaultRoles.GUARDIAN_ROLES, 8384, "guardian mask");
    }

    function _assertModules(System memory s) internal view {
        GuardianModule gm = GuardianModule(s.guardianModule);
        if (gm.twoKeyShutdown()) revert AssertionFailed("two key");
        if (gm.testnetMode()) revert AssertionFailed("testnet mode");
        if (!gm.enforceSafeThreshold()) revert AssertionFailed("safe threshold");
        if (!gm.requiresLooseningConfirm()) revert AssertionFailed("loosening confirm");
        _eq(gm.OWNER_SAFE(), s.ownerSafe, "owner safe");
        _eq(gm.guardian(), s.guardian, "guardian");
        _eq(gm.VAULT(), s.vault, "gm vault");
        _eq(gm.hook(), s.hook, "gm hook");
        if (!gm.closed() || !gm.hookSet()) revert AssertionFailed("gm seal");

        OracleDepositHook hook = OracleDepositHook(s.hook);
        _eq(hook.VAULT(), s.vault, "hook vault");
        _eq(hook.GUARDIAN_MODULE(), s.guardianModule, "hook gm");
        _eq(hook.TIMELOCK(), s.timelock48, "hook tl");
        _eq(hook.cap(), BaseConstants.DEPOSIT_CAP, "cap");
        if (hook.launchUnpaused()) revert AssertionFailed("hook should start paused");
        ChainConfig.Config memory chain = ChainConfig.current();
        _eq(address(hook.priceFeed()), chain.usdcUsdFeed, "price feed");
        if (chain.sequencerMode == ChainConfig.SEQUENCER_REAL) {
            _eq(address(hook.sequencerFeed()), chain.sequencerFeed, "sequencer");
        }
        if (hook.SEQUENCER_MODE() != chain.sequencerMode) revert AssertionFailed("sequencer mode");
        if (hook.TESTNET_PROFILE()) revert AssertionFailed("testnet profile on mainnet launch");

        VeriYieldRoleManager rm = VeriYieldRoleManager(s.roleManager);
        _eq(rm.OWNER(), s.timelock72, "rm owner");
        _eq(rm.vault(), s.vault, "rm vault");
        _eq(rm.GUARDIAN_MODULE(), s.guardianModule, "rm gm");
        _eq(rm.ALLOCATOR_GUARD(), s.guard, "rm guard");
        _eq(rm.REPORTER(), s.reporter, "rm reporter");
        if (!rm.accepted() || !rm.closed()) revert AssertionFailed("rm seal");

        StrategyManagerLock lock = StrategyManagerLock(s.lock);
        _eq(lock.OWNER(), s.timelock72, "sml owner");
        _eq(lock.GUARDIAN_MODULE(), s.guardianModule, "sml guardian module");
        _eq(lock.strategy(), s.strategy, "sml strategy");
        if (lock.MAX_PERFORMANCE_FEE_BPS() != BaseConstants.MAX_PERFORMANCE_FEE_BPS) {
            revert AssertionFailed("fee cap");
        }
        (uint64 feeExpiry,,,,) = lock.pendingFee();
        (uint64 recipientExpiry,,,,) = lock.pendingRecipient();
        if (feeExpiry != 0 || recipientExpiry != 0) revert AssertionFailed("pending fee");
        if (!lock.isSafeRecipient(s.ownerSafe)) revert AssertionFailed("safe recipient");
        if (!lock.accepted() || !lock.closed()) revert AssertionFailed("sml seal");

        AllocatorGuard guard = AllocatorGuard(s.guard);
        _eq(guard.VAULT(), s.vault, "guard vault");
        (bool approved, uint256 capAbs, uint256 capBps, uint256 maxLossBps) = guard.configs(s.strategy);
        if (!approved) revert AssertionFailed("aave not approved");
        _eq(capAbs, BaseConstants.AAVE_CAP_ABS, "cap abs");
        _eq(capBps, BaseConstants.AAVE_CAP_BPS, "cap bps");
        _eq(maxLossBps, BaseConstants.MAX_LOSS_BPS, "max loss");
        _eq(guard.epochMoveBps(), BaseConstants.EPOCH_MOVE_BPS, "epoch");
        _eq(guard.cooldown(), BaseConstants.COOLDOWN, "cooldown");
        if (s.expectedMinIdleBps > BaseConstants.BPS) revert AssertionFailed("min idle bps range");
        _eq(guard.minIdleBps(), s.expectedMinIdleBps, "min idle bps");
        if (!guard.allocators(s.allocator)) revert AssertionFailed("allocator");

        _eq(Reporter(s.reporter).VAULT(), s.vault, "reporter vault");
    }

    function _assertTimelock(address timelock, uint256 delay, System memory s) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        if (tl.getMinDelay() < delay) revert AssertionFailed("delay");
        if (VeriYieldTimelock(payable(timelock)).floor() < delay) revert AssertionFailed("delay floor");
        bytes32 admin = tl.DEFAULT_ADMIN_ROLE();
        if (!tl.hasRole(admin, timelock)) revert AssertionFailed("self admin");
        if (tl.hasRole(admin, address(0)) || tl.hasRole(admin, s.launch) || tl.hasRole(admin, s.ownerSafe)) {
            revert AssertionFailed("external admin");
        }
        if (!tl.hasRole(tl.PROPOSER_ROLE(), s.ownerSafe)) revert AssertionFailed("proposer");
        if (!tl.hasRole(tl.EXECUTOR_ROLE(), s.ownerSafe)) revert AssertionFailed("executor");
        if (!tl.hasRole(tl.CANCELLER_ROLE(), s.ownerSafe)) revert AssertionFailed("owner canceller");
        if (!tl.hasRole(tl.CANCELLER_ROLE(), s.guardianModule)) revert AssertionFailed("guardian canceller");
        if (tl.hasRole(tl.PROPOSER_ROLE(), s.guardianModule)) revert AssertionFailed("guardian proposer");
        if (tl.hasRole(tl.EXECUTOR_ROLE(), address(0))) revert AssertionFailed("open executor");
    }

    function _eq(address a, address b, string memory what) internal pure {
        if (a != b) revert AssertionFailed(what);
    }

    function _eq(uint256 a, uint256 b, string memory what) internal pure {
        if (a != b) revert AssertionFailed(what);
    }
}
