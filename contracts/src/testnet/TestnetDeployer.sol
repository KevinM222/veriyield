// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {VeriYieldTimelock} from "../VeriYieldTimelock.sol";
import {GuardianModule} from "../GuardianModule.sol";
import {OracleDepositHook} from "../OracleDepositHook.sol";
import {Reporter} from "../Reporter.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {VeriYieldRoleManager} from "../VeriYieldRoleManager.sol";
import {BaseConstants} from "../libraries/BaseConstants.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";
import {TestnetConstants} from "./TestnetConstants.sol";
import {TestnetSequencerBypass} from "./TestnetSequencerBypass.sol";
import {TestnetVault} from "./TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "./TestnetDirectAaveStrategy.sol";
import {VeriYieldBoundedTradingStrategy} from "../VeriYieldBoundedTradingStrategy.sol";

/// @notice Result of one Base Sepolia deploy. Not a contract: nothing here is
/// deployed as a factory. The script (and the tests) create each contract with
/// its own `new`, so each creation transaction carries only that contract's initcode.
struct TestnetDeployment {
    address deployer;
    address ownerSafe;
    address guardian;
    address allocator;
    address vault;
    address strategy;
    address hook;
    address guardianModule;
    address reporter;
    address allocatorGuard;
    address roleManager;
    address timelock48;
    address timelock72;
    address sequencerBypass;
    address priceFeed;
    /// @dev Second timelock proposer. Zero on the original testnet deploy path.
    address proposer2;
    /// @dev Bounded trading strategy. Zero on the original single-strategy path.
    address tradingStrategy;
}

/// @notice Optional second strategy and a third timelock proposer. Zero trader
/// keeps the original Aave-only deploy.
struct FreshConfig {
    address trader;
    address proposer3;
    uint256 tradingCapAbs;
    uint256 tradingCapBps;
    uint256 tradingMaxLossBps;
    VeriYieldBoundedTradingStrategy.Limits limits;
}

/// @title TestnetDeployer
/// @notice Shared Base Sepolia deploy sequence.
/// Inherited by the script and by tests. It is abstract on purpose and must not
/// be deployed: its bytecode embeds every child creation code, which is what put
/// the old one-shot factory over the EIP-170 limit. Callers invoke {_deploy} directly
/// (the script does that inside `startBroadcast`, so each `new` and each wiring
/// call is its own transaction from the broadcaster).
///
/// The end state matches the old `TestnetSystem` constructor. `deployer` is the
/// temporary admin (the broadcasting EOA, or the test contract). It is recorded as
/// the role manager's deployer and then sealed with {VeriYieldRoleManager.close}.
/// Owner, guardian, and allocator stay three distinct addresses. Timelocks use the
/// 60 second testnet delay. The seed is deposited to the burn address before the
/// deposit hook is set, so a stale oracle cannot block the seed.
abstract contract TestnetDeployer {
    using SafeERC20 for IERC20;

    /// @dev Not an on-chain contract. The role manager compares this to the vault's FACTORY().
    address public constant FACTORY_MARKER = address(uint160(uint256(keccak256("veriyield.testnet.vault.factory"))));

    /// @dev EIP-170 runtime cap. A deployed contract at or under this size is acceptable.
    uint256 internal constant RUNTIME_LIMIT = 24_576;
    /// @dev EIP-3860 initcode cap. Creation-transaction calldata must fit, constructor args included.
    uint256 internal constant INITCODE_LIMIT = 49_152;

    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error SeedMissing();
    error BadActors();

    /// @notice Deploy and wire the testnet profile.
    /// @dev `actor` must be the address that actually sends these calls. In a broadcast
    /// that is the signer. In a test that is the contract executing this function.
    function _deploy(address actor, address ownerSafe_, address guardian_, address allocator_, uint256 seed_)
        internal
        returns (TestnetDeployment memory)
    {
        return _deploy(actor, ownerSafe_, guardian_, allocator_, seed_, address(0));
    }

    /// @dev `proposer2` is granted proposer and executor on both timelocks when set.
    /// Zero keeps the single-owner path used by the original tests.
    function _deploy(
        address actor,
        address ownerSafe_,
        address guardian_,
        address allocator_,
        uint256 seed_,
        address proposer2_
    ) internal returns (TestnetDeployment memory) {
        FreshConfig memory none;
        return _deploy(actor, ownerSafe_, guardian_, allocator_, seed_, proposer2_, none);
    }

    /// @dev `fresh.trader` adds the bounded trading strategy and approves it on the guard.
    /// `fresh.proposer3` is a third timelock proposer and executor. Zero skips both.
    function _deploy(
        address actor,
        address ownerSafe_,
        address guardian_,
        address allocator_,
        uint256 seed_,
        address proposer2_,
        FreshConfig memory fresh
    ) internal returns (TestnetDeployment memory d) {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
        if (!ChainConfig.isTestnet(block.chainid) && block.chainid != 31337) revert WrongChain(block.chainid);
        ChainConfig.Config memory chain = block.chainid == 31337 ? ChainConfig.baseSepolia() : ChainConfig.forChain(block.chainid);
        if (chain.forkOnly && chain.aavePool == address(0)) revert WrongChain(block.chainid);
        if (ownerSafe_ == address(0) || guardian_ == address(0) || allocator_ == address(0)) revert BadActors();
        if (ownerSafe_ == guardian_ || ownerSafe_ == allocator_ || guardian_ == allocator_) revert BadActors();
        if (
            proposer2_ != address(0)
                && (proposer2_ == actor || proposer2_ == ownerSafe_ || proposer2_ == guardian_ || proposer2_ == allocator_)
        ) revert BadActors();
        if (
            fresh.proposer3 != address(0)
                && (
                    fresh.proposer3 == actor || fresh.proposer3 == ownerSafe_ || fresh.proposer3 == guardian_
                        || fresh.proposer3 == allocator_ || fresh.proposer3 == proposer2_
                )
        ) revert BadActors();
        if (
            fresh.trader != address(0)
                && (fresh.trader == actor || fresh.trader == ownerSafe_ || fresh.trader == guardian_ || fresh.trader == allocator_)
        ) revert BadActors();
        if (seed_ == 0 || IERC20(chain.usdc).balanceOf(actor) < seed_) revert SeedMissing();

        d.deployer = actor;
        d.ownerSafe = ownerSafe_;
        d.guardian = guardian_;
        d.allocator = allocator_;
        d.proposer2 = proposer2_;
        d.priceFeed = chain.usdcUsdFeed;

        (d.timelock48, d.timelock72) = _timelocks(ownerSafe_, actor, proposer2_, fresh.proposer3);
        d.vault = address(new TestnetVault(chain.usdc, actor, FACTORY_MARKER));
        d.guardianModule = _guardian(ownerSafe_, guardian_, d.vault, d.timelock48, d.timelock72, actor);
        _grantCanceller(d.timelock48, d.guardianModule, actor);
        _grantCanceller(d.timelock72, d.guardianModule, actor);

        d.sequencerBypass = address(new TestnetSequencerBypass());
        d.hook = address(
            new OracleDepositHook(
                d.vault,
                d.guardianModule,
                d.timelock48,
                d.priceFeed,
                d.sequencerBypass,
                TestnetConstants.DEPOSIT_CAP,
                true,
                true
            )
        );
        GuardianModule(d.guardianModule).setHook(d.hook);
        GuardianModule(d.guardianModule).close();

        d.strategy = address(
            new TestnetDirectAaveStrategy(d.vault, chain.usdc, chain.aavePool, chain.aUsdc, d.guardianModule)
        );
        d.reporter = address(new Reporter(d.vault));
        d.allocatorGuard = address(new AllocatorGuard(d.vault, d.guardianModule, d.timelock72, allocator_, d.strategy));
        if (fresh.trader != address(0)) {
            d.tradingStrategy = _trading(d, fresh, chain);
            AllocatorGuard(d.allocatorGuard)
                .bootstrapStrategy(d.tradingStrategy, fresh.tradingCapAbs, fresh.tradingCapBps, fresh.tradingMaxLossBps);
        }
        AllocatorGuard(d.allocatorGuard).sealBootstrap();
        d.roleManager = address(
            new VeriYieldRoleManager(
                d.timelock72,
                d.timelock48,
                actor,
                d.guardianModule,
                d.allocatorGuard,
                d.reporter,
                chain.usdc,
                FACTORY_MARKER
            )
        );

        _seedAndHandOff(d, seed_);
    }

    /// @notice External entry so tests can `expectRevert` on the checks.
    /// The script does not call this. Broadcast must use the internal {_deploy}
    /// so each `new` stays at the script's call depth and becomes its own transaction.
    function deployFor(address actor, address ownerSafe_, address guardian_, address allocator_, uint256 seed_)
        external
        returns (TestnetDeployment memory)
    {
        return _deploy(actor, ownerSafe_, guardian_, allocator_, seed_, address(0));
    }

    function deployFor(
        address actor,
        address ownerSafe_,
        address guardian_,
        address allocator_,
        uint256 seed_,
        address proposer2_
    ) external returns (TestnetDeployment memory) {
        return _deploy(actor, ownerSafe_, guardian_, allocator_, seed_, proposer2_);
    }

    function _timelocks(address ownerSafe_, address admin, address proposer2_)
        internal
        returns (address tl48, address tl72)
    {
        return _timelocks(ownerSafe_, admin, proposer2_, address(0));
    }

    function _timelocks(address ownerSafe_, address admin, address proposer2_, address proposer3_)
        internal
        returns (address tl48, address tl72)
    {
        uint256 count = 1;
        if (proposer2_ != address(0)) count++;
        if (proposer3_ != address(0)) count++;
        address[] memory proposers = new address[](count);
        address[] memory executors = new address[](count);
        proposers[0] = ownerSafe_;
        executors[0] = ownerSafe_;
        uint256 n = 1;
        if (proposer2_ != address(0)) {
            proposers[n] = proposer2_;
            executors[n] = proposer2_;
            n++;
        }
        if (proposer3_ != address(0)) {
            proposers[n] = proposer3_;
            executors[n] = proposer3_;
        }
        tl48 =
            address(new VeriYieldTimelock(TestnetConstants.DELAY, proposers, executors, admin, TestnetConstants.DELAY));
        tl72 =
            address(new VeriYieldTimelock(TestnetConstants.DELAY, proposers, executors, admin, TestnetConstants.DELAY));
    }

    function _guardian(address ownerSafe_, address guardian_, address vault_, address tl48, address tl72, address actor)
        internal
        returns (address)
    {
        // Testnet profile: requiresLooseningConfirm() is false. The mainnet launch passes (false, true).
        return address(new GuardianModule(ownerSafe_, guardian_, vault_, tl48, tl72, actor, true, false));
    }

    function _grantCanceller(address timelock, address module, address admin) internal {
        TimelockController tl = TimelockController(payable(timelock));
        tl.grantRole(tl.CANCELLER_ROLE(), module);
        tl.renounceRole(tl.DEFAULT_ADMIN_ROLE(), admin);
    }

    function _seedAndHandOff(TestnetDeployment memory d, uint256 seed_) internal {
        IERC20(TestnetVault(d.vault).asset()).forceApprove(d.vault, seed_);
        TestnetVault(d.vault).deposit(seed_, BaseConstants.BURN);
        TestnetVault(d.vault).set_deposit_hook(d.hook, false);
        TestnetVault(d.vault).add_strategy(d.strategy, true);
        TestnetVault(d.vault).update_max_debt_for_strategy(d.strategy, BaseConstants.AAVE_CAP_ABS);
        if (d.tradingStrategy != address(0)) {
            (, uint256 capAbs,,) = AllocatorGuard(d.allocatorGuard).configs(d.tradingStrategy);
            TestnetVault(d.vault).add_strategy(d.tradingStrategy, true);
            TestnetVault(d.vault).update_max_debt_for_strategy(d.tradingStrategy, capAbs);
        }

        VeriYieldRoleManager(d.roleManager).commitVault(d.vault);
        TestnetVault(d.vault).transfer_role_manager(d.roleManager);
        VeriYieldRoleManager(d.roleManager).acceptVaultRoleManager();
        VeriYieldRoleManager(d.roleManager).grantLaunchRoles(d.timelock48);
        VeriYieldRoleManager(d.roleManager).close();
    }

    function _trading(TestnetDeployment memory d, FreshConfig memory fresh, ChainConfig.Config memory chain)
        internal
        returns (address)
    {
        VeriYieldBoundedTradingStrategy.Init memory init = VeriYieldBoundedTradingStrategy.Init({
            vault: d.vault,
            usdc: chain.usdc,
            weth: chain.weth,
            router: chain.swapRouter02,
            ethUsdFeed: chain.ethUsdFeed,
            usdcUsdFeed: chain.usdcUsdFeed,
            guardianModule: d.guardianModule,
            timelock: d.timelock72,
            trader: fresh.trader
        });
        return address(new VeriYieldBoundedTradingStrategy(init, fresh.limits));
    }
}
