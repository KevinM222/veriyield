// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";
import {IFiatToken} from "../src/interfaces/IFiatToken.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";

/// @notice Shared Base-fork setup. USDC is minted through Circle's masterMinter
/// on the fork. No key and no real funds are used.
abstract contract SystemTest is BaseMainnetFork {
    using SafeERC20 for IERC20;

    uint256 internal constant FORK_BLOCK = 63_924_848;

    VeriYieldLaunch internal launch;
    IYearnVault internal vy;
    address internal vaultAddr;
    address internal tl48;
    address internal tl72;
    address internal hookAddr;
    address internal strategyAddr;
    address internal gmAddr;
    address internal guardAddr;
    address internal reporterAddr;
    address internal lockAddr;
    address internal rmAddr;
    address internal owner;
    address internal guardian;
    address internal allocator;
    address internal alice;

    function setUp() public virtual {
        if (!_selectBaseMainnet(FORK_BLOCK)) {
            vm.skip(true);
            return;
        }
        if (block.chainid != BaseConstants.CHAIN_ID) {
            vm.skip(true);
            return;
        }

        owner = address(new ThresholdSafe(2));
        guardian = makeAddr("guardian");
        allocator = makeAddr("allocator");
        alice = makeAddr("alice");

        uint64 nonce = vm.getNonce(address(this));
        address predicted = vm.computeCreateAddress(address(this), nonce);
        mintUsdc(predicted, BaseConstants.SEED);
        launch = new VeriYieldLaunch(
            VeriYieldLaunch.Config({
                ownerSafe: owner,
                guardian: guardian,
                allocator: allocator,
                performanceFeeBps: BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS,
                minIdle: BaseConstants.MIN_IDLE,
                minIdleBps: BaseConstants.MIN_IDLE_BPS,
                timelock48Delay: BaseConstants.TIMELOCK_48_MIN_DELAY,
                timelock72Delay: BaseConstants.TIMELOCK_72_MIN_DELAY
            })
        );
        vaultAddr = launch.vault();
        vy = IYearnVault(vaultAddr);
        tl48 = launch.timelock48();
        tl72 = launch.timelock72();
        hookAddr = launch.hook();
        strategyAddr = launch.strategy();
        gmAddr = launch.guardianModule();
        guardAddr = launch.allocatorGuard();
        reporterAddr = launch.reporter();
        lockAddr = launch.strategyLock();
        rmAddr = launch.roleManager();

        vm.label(vaultAddr, "vyUSDC");
        vm.label(launch.strategy(), "aave-lender");
        vm.label(launch.guardianModule(), "guardian-module");
        vm.label(owner, "owner-safe");
        vm.label(alice, "alice");
    }

    function mintUsdc(address to, uint256 amount) internal {
        IFiatToken usdc = IFiatToken(BaseConstants.USDC);
        address minter = usdc.masterMinter();
        vm.startPrank(minter);
        usdc.configureMinter(minter, type(uint256).max);
        usdc.mint(to, amount);
        vm.stopPrank();
    }

    function unpause() internal {
        vm.prank(tl48);
        OracleDepositHook(hookAddr).unpauseDeposits();
    }

    function deposit(address user, uint256 amount) internal returns (uint256 shares) {
        mintUsdc(user, amount);
        vm.startPrank(user);
        IERC20(BaseConstants.USDC).forceApprove(vaultAddr, amount);
        shares = vy.deposit(amount, user);
        vm.stopPrank();
    }

    function allocate(uint256 target) internal returns (uint256 debt) {
        vm.prank(allocator);
        AllocatorGuard(guardAddr).setTargetDebt(strategyAddr, target, BaseConstants.MAX_LOSS_BPS);
        debt = vy.strategies(strategyAddr).current_debt;
    }

    function vault() internal view returns (IYearnVault) {
        return vy;
    }

    /// @dev Launch now deploys a {ThresholdSafe} as `owner`, so this is a no-op
    /// kept for tests that still call it.
    function pretendSafeOwner() internal view {
        require(owner.code.length > 0, "owner safe");
    }
}
