// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {VeriYieldTimelock} from "../VeriYieldTimelock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IYearnVault, IYearnVaultFactory} from "../interfaces/IYearnVault.sol";
import {IStrategyControl} from "../interfaces/IStrategyControl.sol";
import {BaseConstants} from "../libraries/BaseConstants.sol";
import {VaultRoles} from "../libraries/VaultRoles.sol";
import {GuardianModule} from "../GuardianModule.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {OracleDepositHook} from "../OracleDepositHook.sol";
import {Reporter} from "../Reporter.sol";
import {VeriYieldRoleManager} from "../VeriYieldRoleManager.sol";
import {StrategyManagerLock} from "../StrategyManagerLock.sol";
import {VeriYieldAaveV3Lender} from "../VeriYieldAaveV3Lender.sol";
import {PostDeployAssertions} from "./PostDeployAssertions.sol";

/// @title VeriYieldLaunch
/// @notice One-transaction deployment of the launch configuration. The contract
/// holds no role after the constructor returns. It does not broadcast; callers
/// (the fork script and the tests) decide the chain, and the script refuses a
/// broadcast context.
contract VeriYieldLaunch {
    using SafeERC20 for IERC20;

    address public immutable ownerSafe;
    address public immutable guardian;
    address public immutable allocator;
    address public immutable timelock48;
    address public immutable timelock72;
    address public immutable guardianModule;
    address public immutable allocatorGuard;
    address public immutable reporter;
    address public immutable roleManager;
    address public immutable hook;
    address public immutable strategyLock;
    address public immutable strategy;
    address public immutable vault;

    error BadActors();
    error SeedMissing();

    constructor(address ownerSafe_, address guardian_, address allocator_) {
        if (ownerSafe_ == address(0) || guardian_ == address(0) || allocator_ == address(0)) revert BadActors();
        if (ownerSafe_ == guardian_ || ownerSafe_ == allocator_ || guardian_ == allocator_) revert BadActors();
        if (IERC20(BaseConstants.USDC).balanceOf(address(this)) < BaseConstants.SEED) revert SeedMissing();

        ownerSafe = ownerSafe_;
        guardian = guardian_;
        allocator = allocator_;

        (address tl48, address tl72) = _timelocks(ownerSafe_);
        timelock48 = tl48;
        timelock72 = tl72;

        address vault_ = IYearnVaultFactory(BaseConstants.VAULT_FACTORY)
            .deploy_new_vault(
                BaseConstants.USDC,
                BaseConstants.VAULT_NAME,
                BaseConstants.VAULT_SYMBOL,
                address(this),
                BaseConstants.PROFIT_UNLOCK
            );
        vault = vault_;

        // Mainnet profile: testnet mode off, Safe threshold enforced. Two-key
        // shutdown then requires getThreshold() >= 2 on the owner Safe.
        GuardianModule gm = new GuardianModule(ownerSafe_, guardian_, vault_, tl48, tl72, address(this), false, true);
        guardianModule = address(gm);
        _grantCanceller(tl48, address(gm));
        _grantCanceller(tl72, address(gm));

        Reporter reporter_ = new Reporter(vault_);
        reporter = address(reporter_);

        OracleDepositHook hook_ =
            new OracleDepositHook(vault_, address(gm), tl48, address(0), address(0), 0, false, false);
        hook = address(hook_);
        gm.setHook(address(hook_));

        VeriYieldAaveV3Lender strategy_ = new VeriYieldAaveV3Lender(vault_);
        strategy = address(strategy_);
        _configureStrategy(address(strategy_), vault_, address(reporter_), address(gm));

        StrategyManagerLock lock = new StrategyManagerLock(tl72, address(this));
        strategyLock = address(lock);
        IStrategyControl(address(strategy_)).setPendingManagement(address(lock));
        lock.commitStrategy(address(strategy_));
        lock.acceptManagement();
        lock.close();

        AllocatorGuard guard = new AllocatorGuard(vault_, address(gm), tl72, allocator_, address(strategy_));
        guard.sealBootstrap();
        allocatorGuard = address(guard);

        VeriYieldRoleManager rm = new VeriYieldRoleManager(
            tl72, tl48, address(this), address(gm), address(guard), address(reporter_), address(0), address(0)
        );
        roleManager = address(rm);

        _configureVault(vault_, address(strategy_), address(hook_));
        rm.commitVault(vault_);
        IYearnVault(vault_).transfer_role_manager(address(rm));
        rm.acceptVaultRoleManager();
        rm.grantLaunchRoles(tl48);
        rm.close();
        gm.close();

        PostDeployAssertions.System memory system = PostDeployAssertions.System({
            launch: address(this),
            ownerSafe: ownerSafe_,
            guardian: guardian_,
            allocator: allocator_,
            vault: vault_,
            strategy: address(strategy_),
            lock: address(lock),
            roleManager: address(rm),
            hook: address(hook_),
            guard: address(guard),
            guardianModule: address(gm),
            reporter: address(reporter_),
            timelock48: tl48,
            timelock72: tl72
        });
        new PostDeployAssertions().assertAll(system);
    }

    function _timelocks(address ownerSafe_) internal returns (address tl48, address tl72) {
        address[] memory proposers = new address[](1);
        proposers[0] = ownerSafe_;
        address[] memory executors = new address[](1);
        executors[0] = ownerSafe_;
        TimelockController a = new VeriYieldTimelock(48 hours, proposers, executors, address(this), 48 hours);
        TimelockController b = new VeriYieldTimelock(72 hours, proposers, executors, address(this), 72 hours);
        tl48 = address(a);
        tl72 = address(b);
    }

    function _grantCanceller(address timelock, address module) internal {
        TimelockController tl = TimelockController(payable(timelock));
        tl.grantRole(tl.CANCELLER_ROLE(), module);
        tl.renounceRole(tl.DEFAULT_ADMIN_ROLE(), address(this));
    }

    function _configureStrategy(address strategy_, address vault_, address keeper_, address emergency_) internal {
        IStrategyControl control = IStrategyControl(strategy_);
        control.setPerformanceFee(0);
        control.setPerformanceFeeRecipient(vault_);
        control.setProfitMaxUnlockTime(0);
        control.setKeeper(keeper_);
        control.setEmergencyAdmin(emergency_);
    }

    function _configureVault(address vault_, address strategy_, address hook_) internal {
        IYearnVault yearn = IYearnVault(vault_);
        uint256 temp = VaultRoles.ADD_STRATEGY_MANAGER | VaultRoles.MAX_DEBT_MANAGER | VaultRoles.DEPOSIT_LIMIT_MANAGER
            | VaultRoles.MINIMUM_IDLE_MANAGER;
        yearn.set_role(address(this), temp);
        yearn.set_deposit_limit(type(uint256).max, false);
        IERC20(BaseConstants.USDC).forceApprove(vault_, BaseConstants.SEED);
        uint256 seeded = yearn.deposit(BaseConstants.SEED, BaseConstants.BURN);
        if (seeded != BaseConstants.SEED) revert SeedMissing();
        yearn.set_deposit_hook(hook_, false);
        yearn.add_strategy(strategy_, true);
        yearn.update_max_debt_for_strategy(strategy_, BaseConstants.AAVE_CAP_ABS);
        yearn.set_minimum_total_idle(BaseConstants.MIN_IDLE);
        yearn.set_role(address(this), 0);
    }
}
