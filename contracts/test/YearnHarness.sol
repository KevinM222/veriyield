// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {IYearnVault, IYearnVaultFactory} from "../src/interfaces/IYearnVault.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {Reporter} from "../src/Reporter.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {MockUSDC, MockYieldStrategy} from "./mocks/YearnMocks.sol";

/// @notice Production module wiring on the real Yearn v3 factory and the real
/// TokenizedStrategy implementation. The asset is {MockUSDC}. The strategy does
/// not touch Aave. Callers fork Base first so the factory and the strategy
/// implementation have code. This contract is not a deployment path.
contract YearnHarness {
    using SafeERC20 for IERC20;

    MockUSDC public immutable usdc;
    address public immutable ownerSafe;
    address public immutable guardian;
    address public immutable allocator;
    address public immutable timelock48;
    address public immutable timelock72;
    address public guardianModule;
    address public allocatorGuard;
    address public reporter;
    address public roleManager;
    address public hook;
    address public strategyLock;
    address public strategy;
    address public immutable vault;
    address public immutable sink;

    error BadActors();
    error SeedMissing();

    constructor(address ownerSafe_, address guardian_, address allocator_) {
        if (ownerSafe_ == address(0) || guardian_ == address(0) || allocator_ == address(0)) revert BadActors();
        if (ownerSafe_ == guardian_ || ownerSafe_ == allocator_ || guardian_ == allocator_) revert BadActors();
        ownerSafe = ownerSafe_;
        guardian = guardian_;
        allocator = allocator_;

        MockUSDC token = MockUSDC(BaseConstants.USDC);
        usdc = token;
        sink = address(uint160(uint256(keccak256("veriyield.yearn.invariant.sink"))));
        token.mint(address(this), BaseConstants.SEED);

        (address tl48, address tl72) = _timelocks(ownerSafe_);
        timelock48 = tl48;
        timelock72 = tl72;

        address vault_ = IYearnVaultFactory(BaseConstants.VAULT_FACTORY)
            .deploy_new_vault(
                address(token), BaseConstants.VAULT_NAME, BaseConstants.VAULT_SYMBOL, address(this), BaseConstants.PROFIT_UNLOCK
            );
        vault = vault_;
        _wire(vault_, tl48, tl72, address(token));
    }

    function _wire(address vault_, address tl48, address tl72, address token) internal {
        GuardianModule gm = new GuardianModule(ownerSafe, guardian, vault_, tl48, tl72, address(this), false, true);
        guardianModule = address(gm);
        _grantCanceller(tl48, address(gm));
        _grantCanceller(tl72, address(gm));

        Reporter reporter_ = new Reporter(vault_);
        reporter = address(reporter_);
        OracleDepositHook hook_ =
            new OracleDepositHook(vault_, address(gm), tl48, address(0), address(0), 0, false, false);
        hook = address(hook_);
        gm.setHook(address(hook_));
        _strategyAndRoles(vault_, tl48, tl72, token, address(gm), address(reporter_));
        gm.close();
    }

    function _strategyAndRoles(
        address vault_,
        address tl48,
        address tl72,
        address token,
        address gm,
        address reporter_
    ) internal {
        MockYieldStrategy strategy_ = new MockYieldStrategy(token, sink);
        strategy = address(strategy_);
        _configureStrategy(address(strategy_), reporter_, gm);

        StrategyManagerLock lock = new StrategyManagerLock(tl72, address(this), gm);
        strategyLock = address(lock);
        IStrategyControl(address(strategy_)).setPendingManagement(address(lock));
        lock.commitStrategy(address(strategy_));
        lock.acceptManagement();
        lock.close();

        AllocatorGuard guard = new AllocatorGuard(vault_, gm, tl72, allocator, address(strategy_));
        allocatorGuard = address(guard);
        VeriYieldRoleManager rm = new VeriYieldRoleManager(tl72, tl48, address(this), gm, address(guard), reporter_, token, BaseConstants.VAULT_FACTORY);
        roleManager = address(rm);
        _configureVault(vault_, address(strategy_), hook);
        rm.commitVault(vault_);
        IYearnVault(vault_).transfer_role_manager(address(rm));
        rm.acceptVaultRoleManager();
        rm.grantLaunchRoles(tl48);
        rm.close();
    }

    function _timelocks(address ownerSafe_) internal returns (address tl48, address tl72) {
        address[] memory proposers = new address[](1);
        proposers[0] = ownerSafe_;
        address[] memory executors = new address[](1);
        executors[0] = ownerSafe_;
        tl48 = address(new VeriYieldTimelock(48 hours, proposers, executors, address(this), 48 hours));
        tl72 = address(new VeriYieldTimelock(72 hours, proposers, executors, address(this), 72 hours));
    }

    function _grantCanceller(address timelock, address module) internal {
        TimelockController tl = TimelockController(payable(timelock));
        tl.grantRole(tl.CANCELLER_ROLE(), module);
        tl.renounceRole(tl.DEFAULT_ADMIN_ROLE(), address(this));
    }

    function _configureStrategy(address strategy_, address keeper_, address emergency_) internal {
        IStrategyControl control = IStrategyControl(strategy_);
        control.setPerformanceFee(BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        control.setPerformanceFeeRecipient(ownerSafe);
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
        IERC20(address(usdc)).forceApprove(vault_, BaseConstants.SEED);
        uint256 seeded = yearn.deposit(BaseConstants.SEED, BaseConstants.BURN);
        if (seeded != BaseConstants.SEED) revert SeedMissing();
        yearn.set_deposit_hook(hook_, false);
        yearn.add_strategy(strategy_, true);
        yearn.update_max_debt_for_strategy(strategy_, BaseConstants.AAVE_CAP_ABS);
        yearn.set_minimum_total_idle(BaseConstants.MIN_IDLE);
        yearn.set_role(address(this), 0);
    }
}
