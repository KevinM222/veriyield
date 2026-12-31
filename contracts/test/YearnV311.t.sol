// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {YearnV311, IYearnFactoryGov} from "../src/launch/YearnV311.sol";
import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";

/// @notice Optimism and Polygon forks deploy Yearn's published V3.1.1 bytecode,
/// hand governance to a threshold-2 Safe, and run the mainnet launch path.
contract YearnV311ForkTest is Test {
    function test_optimismLaunchAfterYearnDeploy() public {
        _launch(vm.envOr("OPTIMISM_RPC_URL", string("https://mainnet.optimism.io")), 10);
    }

    function test_polygonLaunchAfterYearnDeploy() public {
        _launch(vm.envOr("POLYGON_RPC_URL", string("https://polygon-bor.publicnode.com")), 137);
    }

    function test_runtimeMismatchRefusesLaunch() public {
        vm.createSelectFork(vm.envOr("OPTIMISM_RPC_URL", string("https://mainnet.optimism.io")));
        address safe = address(new ThresholdSafe(2));
        YearnReadyProbe probe = new YearnReadyProbe();
        vm.expectRevert(abi.encodeWithSelector(YearnV311.YearnMismatch.selector, "factory code"));
        probe.check(safe);
    }

    function _launch(string memory rpc, uint256 chainId) internal {
        vm.createSelectFork(rpc);
        assertEq(block.chainid, chainId);
        ChainConfig.Config memory cfg = ChainConfig.forChain(chainId);
        assertEq(cfg.vaultFactory, YearnV311.FACTORY);
        assertEq(cfg.tokenizedStrategy, YearnV311.TOKENIZED_STRATEGY);

        YearnV311.deployPublished(
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.init.hex"))
        );
        YearnV311.assertRuntimeMatch();
        assertEq(YearnV311.FACTORY.codehash, YearnV311.FACTORY_CODEHASH);
        assertEq(YearnV311.VAULT_ORIGINAL.codehash, YearnV311.ORIGINAL_CODEHASH);
        assertEq(YearnV311.TOKENIZED_STRATEGY.codehash, YearnV311.STRATEGY_CODEHASH);

        address safe = address(new ThresholdSafe(2));
        address current = IYearnFactoryGov(YearnV311.FACTORY).governance();
        vm.prank(current);
        IYearnFactoryGov(YearnV311.FACTORY).transferGovernance(safe);
        vm.prank(safe);
        IYearnFactoryGov(YearnV311.FACTORY).acceptGovernance();
        vm.startPrank(safe);
        IYearnFactoryGov(YearnV311.FACTORY).set_protocol_fee_recipient(safe);
        IYearnFactoryGov(YearnV311.FACTORY).set_protocol_fee_bps(0);
        vm.stopPrank();
        YearnV311.requireLaunchReady(safe);

        address guardian = makeAddr("guardian");
        address allocator = makeAddr("allocator");
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        _fund(cfg.usdc, predicted, BaseConstants.SEED);
        VeriYieldLaunch launch = new VeriYieldLaunch(
            VeriYieldLaunch.Config({
                ownerSafe: safe,
                guardian: guardian,
                allocator: allocator,
                performanceFeeBps: BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS,
                minIdle: BaseConstants.MIN_IDLE,
                minIdleBps: BaseConstants.MIN_IDLE_BPS,
                timelock48Delay: BaseConstants.TIMELOCK_48_MIN_DELAY,
                timelock72Delay: BaseConstants.TIMELOCK_72_MIN_DELAY
            })
        );

        address timelock48 = launch.timelock48();
        address hook = launch.hook();
        vm.prank(timelock48);
        OracleDepositHook(hook).unpauseDeposits();

        address user = makeAddr("user");
        _fund(cfg.usdc, user, 20e6);
        vm.startPrank(user);
        IERC20(cfg.usdc).approve(launch.vault(), 20e6);
        uint256 shares = IYearnVault(launch.vault()).deposit(20e6, user);
        vm.stopPrank();
        assertGt(shares, 0);

        address guard = launch.allocatorGuard();
        address strategy = launch.strategy();
        address vault = launch.vault();
        vm.prank(allocator);
        AllocatorGuard(guard).setTargetDebt(strategy, 5e6, 10);
        assertGt(IYearnVault(vault).strategies(strategy).current_debt, 0);

        address reporter = launch.reporter();
        vm.prank(reporter);
        IStrategyControl(strategy).report();
        assertEq(IStrategyControl(strategy).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(IStrategyControl(strategy).performanceFeeRecipient(), safe);
        vm.startPrank(user);
        IYearnVault(vault).redeem(shares, user, user, 10);
        vm.stopPrank();
        assertEq(IYearnVault(vault).balanceOf(user), 0);
        assertGt(IERC20(cfg.usdc).balanceOf(user), 0);
    }

    function _fund(address token, address to, uint256 amount) internal {
        deal(token, to, amount);
        if (IERC20(token).balanceOf(to) < amount) {
            revert("fund");
        }
    }
}

contract YearnReadyProbe {
    function check(address governanceSafe) external view {
        YearnV311.requireLaunchReady(governanceSafe);
    }
}
