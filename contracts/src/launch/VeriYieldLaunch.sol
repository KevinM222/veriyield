// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {VeriYieldTimelock} from "../VeriYieldTimelock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IYearnVault, IYearnVaultFactory} from "../interfaces/IYearnVault.sol";
import {IStrategyControl} from "../interfaces/IStrategyControl.sol";
import {BaseConstants} from "../libraries/BaseConstants.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";
import {VaultRoles} from "../libraries/VaultRoles.sol";
import {GuardianModule} from "../GuardianModule.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {OracleDepositHook} from "../OracleDepositHook.sol";
import {Reporter} from "../Reporter.sol";
import {VeriYieldRoleManager} from "../VeriYieldRoleManager.sol";
import {StrategyManagerLock} from "../StrategyManagerLock.sol";
import {VeriYieldAaveV3Lender} from "../VeriYieldAaveV3Lender.sol";
import {PostDeployAssertions} from "./PostDeployAssertions.sol";
import {MainnetReadiness} from "./MainnetReadiness.sol";
import {YearnV311} from "./YearnV311.sol";
import {SafeThreshold} from "../libraries/SafeThreshold.sol";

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
    uint16 public immutable performanceFeeBps;
    uint256 public immutable minIdle;
    uint256 public immutable minIdleBps;
    uint256 public immutable timelock48Delay;
    uint256 public immutable timelock72Delay;

    error BadActors();
    error SeedMissing();
    error FeeOutOfRange(uint16 fee);
    error IdleOutOfRange();

    /// @notice Deploy-time launch numbers. Scripts default the fee to 800 bps
    /// and the idle floors to 0 USDC and 0 bps.
    struct Config {
        address ownerSafe;
        address guardian;
        address allocator;
        uint16 performanceFeeBps;
        uint256 minIdle;
        uint256 minIdleBps;
        uint256 timelock48Delay;
        uint256 timelock72Delay;
    }

    function defaultConfig(address ownerSafe_, address guardian_, address allocator_)
        public
        pure
        returns (Config memory)
    {
        return Config({
            ownerSafe: ownerSafe_,
            guardian: guardian_,
            allocator: allocator_,
            performanceFeeBps: BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS,
            minIdle: BaseConstants.MIN_IDLE,
            minIdleBps: BaseConstants.MIN_IDLE_BPS,
            timelock48Delay: BaseConstants.TIMELOCK_48_MIN_DELAY,
            timelock72Delay: BaseConstants.TIMELOCK_72_MIN_DELAY
        });
    }

    constructor(Config memory config) {
        address ownerSafe_ = config.ownerSafe;
        address guardian_ = config.guardian;
        address allocator_ = config.allocator;
        if (ownerSafe_ == address(0) || guardian_ == address(0) || allocator_ == address(0)) revert BadActors();
        if (ownerSafe_ == guardian_ || ownerSafe_ == allocator_ || guardian_ == allocator_) revert BadActors();
        _requireSafe(ownerSafe_);
        if (config.performanceFeeBps > BaseConstants.MAX_PERFORMANCE_FEE_BPS) {
            revert FeeOutOfRange(config.performanceFeeBps);
        }
        if (config.minIdleBps > BaseConstants.BPS || config.minIdle > BaseConstants.DEPOSIT_CAP) revert IdleOutOfRange();
        // Mainnet profile. A 60 second delay cannot pass, including on chain 8453.
        MainnetReadiness.requireProfileDelays(true, block.chainid, config.timelock48Delay, config.timelock72Delay);
        YearnV311.requireLaunchReady(ownerSafe_);
        if (IERC20(ChainConfig.current().usdc).balanceOf(address(this)) < BaseConstants.SEED) revert SeedMissing();

        ownerSafe = ownerSafe_;
        guardian = guardian_;
        allocator = allocator_;
        performanceFeeBps = config.performanceFeeBps;
        minIdle = config.minIdle;
        minIdleBps = config.minIdleBps;
        timelock48Delay = config.timelock48Delay;
        timelock72Delay = config.timelock72Delay;

        (address tl48, address tl72) = _timelocks(ownerSafe_, config.timelock48Delay, config.timelock72Delay);
        timelock48 = tl48;
        timelock72 = tl72;
        Deployed memory d = _deploySystem(config);
        vault = d.vault;
        guardianModule = d.guardianModule;
        reporter = d.reporter;
        hook = d.hook;
        strategy = d.strategy;
        strategyLock = d.strategyLock;
        allocatorGuard = d.allocatorGuard;
        roleManager = d.roleManager;
        _assertLaunch();
    }

    struct Deployed {
        address vault;
        address guardianModule;
        address reporter;
        address hook;
        address strategy;
        address strategyLock;
        address allocatorGuard;
        address roleManager;
    }

    function _deploySystem(Config memory config) internal returns (Deployed memory d) {
        ChainConfig.Config memory chain = ChainConfig.current();
        if (chain.vaultFactory == address(0) || chain.vaultFactory.code.length == 0) revert BadActors();
        d.vault = IYearnVaultFactory(chain.vaultFactory)
            .deploy_new_vault(
                chain.usdc,
                BaseConstants.VAULT_NAME,
                BaseConstants.VAULT_SYMBOL,
                address(this),
                BaseConstants.PROFIT_UNLOCK
            );

        GuardianModule gm = new GuardianModule(
            ownerSafe, guardian, d.vault, timelock48, timelock72, address(this), false, true
        );
        d.guardianModule = address(gm);
        _grantCanceller(timelock48, address(gm));
        _grantCanceller(timelock72, address(gm));

        d.reporter = address(new Reporter(d.vault));

        OracleDepositHook hook_ =
            new OracleDepositHook(d.vault, address(gm), timelock48, address(0), address(0), 0, false, false);
        d.hook = address(hook_);
        gm.setHook(address(hook_));

        VeriYieldAaveV3Lender strategy_ = new VeriYieldAaveV3Lender(d.vault);
        d.strategy = address(strategy_);
        _configureStrategy(d.strategy, ownerSafe, d.reporter, address(gm), performanceFeeBps);

        StrategyManagerLock lock = new StrategyManagerLock(timelock72, address(this), address(gm));
        d.strategyLock = address(lock);
        IStrategyControl(d.strategy).setPendingManagement(address(lock));
        lock.commitStrategy(d.strategy);
        lock.acceptManagement();
        lock.close();

        AllocatorGuard guard = new AllocatorGuard(d.vault, address(gm), timelock72, allocator, d.strategy);
        guard.bootstrapMinIdleBps(config.minIdleBps);
        guard.sealBootstrap();
        d.allocatorGuard = address(guard);

        VeriYieldRoleManager rm = new VeriYieldRoleManager(
            timelock72, timelock48, address(this), address(gm), address(guard), d.reporter, address(0), address(0)
        );
        d.roleManager = address(rm);

        _configureVault(d.vault, d.strategy, d.hook, minIdle);
        rm.commitVault(d.vault);
        IYearnVault(d.vault).transfer_role_manager(address(rm));
        rm.acceptVaultRoleManager();
        rm.grantLaunchRoles(timelock48);
        rm.close();
        gm.close();
    }

    function _assertLaunch() internal {
        new PostDeployAssertions().assertAll(
            PostDeployAssertions.System({
                launch: address(this),
                ownerSafe: ownerSafe,
                guardian: guardian,
                allocator: allocator,
                vault: vault,
                strategy: strategy,
                lock: strategyLock,
                roleManager: roleManager,
                hook: hook,
                guard: allocatorGuard,
                guardianModule: guardianModule,
                reporter: reporter,
                timelock48: timelock48,
                timelock72: timelock72,
                expectedPerformanceFee: performanceFeeBps,
                expectedMinIdle: minIdle,
                expectedMinIdleBps: minIdleBps
            })
        );
    }

    function _timelocks(address ownerSafe_, uint256 delay48, uint256 delay72)
        internal
        returns (address tl48, address tl72)
    {
        address[] memory proposers = new address[](1);
        proposers[0] = ownerSafe_;
        address[] memory executors = new address[](1);
        executors[0] = ownerSafe_;
        // Floor stays at the mainnet minimum so updateDelay cannot drop under 48h / 72h.
        TimelockController a = new VeriYieldTimelock(
            delay48, proposers, executors, address(this), BaseConstants.TIMELOCK_48_MIN_DELAY
        );
        TimelockController b = new VeriYieldTimelock(
            delay72, proposers, executors, address(this), BaseConstants.TIMELOCK_72_MIN_DELAY
        );
        tl48 = address(a);
        tl72 = address(b);
    }

    function _grantCanceller(address timelock, address module) internal {
        TimelockController tl = TimelockController(payable(timelock));
        tl.grantRole(tl.CANCELLER_ROLE(), module);
        tl.renounceRole(tl.DEFAULT_ADMIN_ROLE(), address(this));
    }

    function _configureStrategy(
        address strategy_,
        address recipient_,
        address keeper_,
        address emergency_,
        uint16 feeBps_
    ) internal {
        IStrategyControl control = IStrategyControl(strategy_);
        _requireSafe(recipient_);
        control.setPerformanceFee(feeBps_);
        control.setPerformanceFeeRecipient(recipient_);
        control.setProfitMaxUnlockTime(0);
        control.setKeeper(keeper_);
        control.setEmergencyAdmin(emergency_);
    }

    /// @dev Recipient and owner Safe must have code and answer getThreshold() >= 2.
    /// The address is a deploy-time parameter. This contract does not hardcode a Safe.
    function _requireSafe(address account) internal view {
        if (!SafeThreshold.atLeastTwo(account)) revert BadActors();
    }

    function _configureVault(address vault_, address strategy_, address hook_, uint256 minIdle_) internal {
        IYearnVault yearn = IYearnVault(vault_);
        uint256 temp = VaultRoles.ADD_STRATEGY_MANAGER | VaultRoles.MAX_DEBT_MANAGER | VaultRoles.DEPOSIT_LIMIT_MANAGER
            | VaultRoles.MINIMUM_IDLE_MANAGER | VaultRoles.QUEUE_MANAGER;
        yearn.set_role(address(this), temp);
        yearn.set_deposit_limit(type(uint256).max, false);
        IERC20(ChainConfig.current().usdc).forceApprove(vault_, BaseConstants.SEED);
        uint256 seeded = yearn.deposit(BaseConstants.SEED, BaseConstants.BURN);
        if (seeded != BaseConstants.SEED) revert SeedMissing();
        yearn.set_deposit_hook(hook_, false);
        yearn.add_strategy(strategy_, true);
        address[] memory queue = new address[](1);
        queue[0] = strategy_;
        yearn.set_default_queue(queue);
        yearn.set_use_default_queue(true);
        yearn.update_max_debt_for_strategy(strategy_, BaseConstants.AAVE_CAP_ABS);
        yearn.set_minimum_total_idle(minIdle_);
        yearn.set_role(address(this), 0);
    }
}
