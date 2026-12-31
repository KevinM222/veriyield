// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {YearnV311, IYearnFactoryGov} from "../src/launch/YearnV311.sol";

interface IYearnFactoryAdmin {
    function transferGovernance(address newGovernance) external;
    function acceptGovernance() external;
    function set_protocol_fee_recipient(address newRecipient) external;
    function set_protocol_fee_bps(uint16 newFeeBps) external;
    function set_custom_protocol_fee_bps(address vault, uint16 newCustomProtocolFee) external;
    function protocol_fee_config() external view returns (uint16 feeBps, address recipient);
    function use_custom_protocol_fee(address vault) external view returns (bool);
}
import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {MainnetReadiness} from "../src/launch/MainnetReadiness.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {PostDeployAssertions} from "../src/launch/PostDeployAssertions.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";

/// @notice Optimism and Polygon forks deploy Yearn's published V3.1.1 bytecode
/// under Yearn InitGov and run the mainnet launch path.
contract YearnV311ForkTest is BaseMainnetFork {
    /// @dev Recent blocks the public OP and Polygon RPCs served on 2026-12-31.
    /// Pinning keeps CI on one cached block instead of a new head on every test.
    uint256 internal constant OPTIMISM_PIN = 161_543_963;

    function test_optimismLaunchAfterYearnDeploy() public {
        require(_selectOptimism(), "optimism fork");
        _launchReady(10);
    }

    function test_polygonLaunchAfterYearnDeploy() public {
        require(_selectPolygon(), "polygon fork");
        _launchReady(137);
    }

    function test_runtimeMismatchRefusesLaunch() public {
        require(_selectOptimism(), "optimism fork");
        YearnReadyProbe probe = new YearnReadyProbe();
        vm.expectRevert(abi.encodeWithSelector(YearnV311.YearnMismatch.selector, "factory code"));
        probe.check();
    }

    function test_nonZeroProtocolFeeFailsTheGate() public {
        _readyOptimism();
        address gov = YearnV311.PUBLISHED_GOVERNANCE;
        vm.startPrank(gov);
        IYearnFactoryAdmin(YearnV311.FACTORY).set_protocol_fee_recipient(makeAddr("yearn fee"));
        IYearnFactoryAdmin(YearnV311.FACTORY).set_protocol_fee_bps(1);
        vm.stopPrank();
        YearnReadyProbe probe = new YearnReadyProbe();
        vm.expectRevert(abi.encodeWithSelector(YearnV311.YearnMismatch.selector, "protocol fee"));
        probe.check();
    }

    function test_pendingGovernanceFailsTheGate() public {
        _readyOptimism();
        address next = makeAddr("pending governance");
        vm.prank(YearnV311.PUBLISHED_GOVERNANCE);
        IYearnFactoryAdmin(YearnV311.FACTORY).transferGovernance(next);
        YearnReadyProbe probe = new YearnReadyProbe();
        vm.expectRevert(abi.encodeWithSelector(YearnV311.YearnMismatch.selector, "pending governance"));
        probe.check();
    }

    function test_customProtocolFeeOnStrategyFailsPostDeploy() public {
        require(_selectOptimism(), "optimism fork");
        _deployAndMatch();
        MainnetReadiness.requireYearnReady();
        address safe = address(new ThresholdSafe(2));
        VeriYieldLaunch launch = _deployLaunch(safe, makeAddr("allocator"), ChainConfig.forChain(10).usdc, false);
        PostDeployAssertions.System memory system = _system(launch);
        new PostDeployAssertions().assertAll(system);

        IYearnFactoryAdmin factory = IYearnFactoryAdmin(YearnV311.FACTORY);
        (, address recipient) = factory.protocol_fee_config();
        vm.startPrank(YearnV311.PUBLISHED_GOVERNANCE);
        if (recipient == address(0)) factory.set_protocol_fee_recipient(makeAddr("yearn fee"));
        factory.set_custom_protocol_fee_bps(launch.strategy(), 1);
        vm.stopPrank();
        assertTrue(factory.use_custom_protocol_fee(launch.strategy()));

        PostDeployAssertions assertions = new PostDeployAssertions();
        vm.expectRevert(abi.encodeWithSelector(YearnV311.YearnMismatch.selector, "custom fee"));
        assertions.assertAll(system);
    }

    function test_governanceMismatchFailsTheGate() public {
        _readyOptimism();
        address next = makeAddr("other governance");
        vm.prank(YearnV311.PUBLISHED_GOVERNANCE);
        IYearnFactoryAdmin(YearnV311.FACTORY).transferGovernance(next);
        vm.prank(next);
        IYearnFactoryAdmin(YearnV311.FACTORY).acceptGovernance();
        YearnReadyProbe probe = new YearnReadyProbe();
        vm.expectRevert(abi.encodeWithSelector(YearnV311.YearnMismatch.selector, "governance"));
        probe.check();
    }

    function test_baseRuntimeMatchesStoredReferenceBytes() public {
        require(_selectPinnedMainnet(8453), "base fork");
        YearnV311.assertRuntimeBytes(
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.runtime.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.runtime.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.runtime.hex"))
        );
        MainnetReadiness.requireYearnReady();
    }

    function _readyOptimism() internal {
        require(_selectOptimism(), "optimism fork");
        _deployAndMatch();
        MainnetReadiness.requireYearnReady();
    }

    /// @dev Pin a cached Optimism block. Prefer the env URL, then publicnode and
    /// drpc, and keep `mainnet.optimism.io` last because it rate-limits CI.
    function _selectOptimism() internal returns (bool) {
        string[4] memory rpcs;
        if (vm.envExists("OPTIMISM_RPC_URL")) rpcs[0] = vm.envString("OPTIMISM_RPC_URL");
        rpcs[1] = "https://optimism.publicnode.com";
        rpcs[2] = "https://optimism.drpc.org";
        rpcs[3] = "https://mainnet.optimism.io";
        return _selectRpcs(rpcs, 10, OPTIMISM_PIN);
    }

    /// @dev Polygon public RPCs reject archive reads of an older pin, so reuse the
    /// head block cached by the first successful fork in this run.
    function _selectPolygon() internal returns (bool) {
        string[4] memory rpcs;
        if (vm.envExists("POLYGON_RPC_URL")) rpcs[0] = vm.envString("POLYGON_RPC_URL");
        rpcs[1] = "https://polygon.drpc.org";
        rpcs[2] = "https://polygon-bor.publicnode.com";
        uint256 cached = _cachedPin(137);
        if (cached != 0 && _selectRpcs(rpcs, 137, cached)) return true;
        if (!_selectRpcs(rpcs, 137, 0)) return false;
        _cachePin(137, block.number);
        return true;
    }

    function _cachedPin(uint256 chainId) internal view returns (uint256) {
        string memory path = string.concat("./cache/fork-pin-", vm.toString(chainId));
        if (!vm.exists(path)) return 0;
        return vm.parseUint(vm.readFile(path));
    }

    function _cachePin(uint256 chainId, uint256 pin) internal {
        vm.writeFile(string.concat("./cache/fork-pin-", vm.toString(chainId)), vm.toString(pin));
    }

    function _launchReady(uint256 chainId) internal {
        assertEq(block.chainid, chainId);
        _deployAndMatch();
        MainnetReadiness.requireYearnReady();
        address safe = address(new ThresholdSafe(2));
        VeriYieldLaunch launch = _deployLaunch(safe, makeAddr("allocator"), ChainConfig.forChain(chainId).usdc, true);
        _userPath(launch, makeAddr("allocator"), ChainConfig.forChain(chainId).usdc, safe);
    }

    function _deployLaunch(address safe, address allocator, address usdc, bool unpause)
        internal
        returns (VeriYieldLaunch launch)
    {
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        _fund(usdc, predicted, BaseConstants.SEED);
        launch = new VeriYieldLaunch(
            VeriYieldLaunch.Config({
                ownerSafe: safe,
                guardian: makeAddr("guardian"),
                allocator: allocator,
                performanceFeeBps: BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS,
                minIdle: BaseConstants.MIN_IDLE,
                minIdleBps: BaseConstants.MIN_IDLE_BPS,
                timelock48Delay: BaseConstants.TIMELOCK_48_MIN_DELAY,
                timelock72Delay: BaseConstants.TIMELOCK_72_MIN_DELAY
            })
        );
        if (unpause) {
            address timelock48 = launch.timelock48();
            address hook = launch.hook();
            vm.prank(timelock48);
            OracleDepositHook(hook).unpauseDeposits();
        }
    }

    function _system(VeriYieldLaunch launch) internal view returns (PostDeployAssertions.System memory) {
        return PostDeployAssertions.System({
            launch: address(launch),
            ownerSafe: launch.ownerSafe(),
            guardian: launch.guardian(),
            allocator: launch.allocator(),
            vault: launch.vault(),
            strategy: launch.strategy(),
            lock: launch.strategyLock(),
            roleManager: launch.roleManager(),
            hook: launch.hook(),
            guard: launch.allocatorGuard(),
            guardianModule: launch.guardianModule(),
            reporter: launch.reporter(),
            timelock48: launch.timelock48(),
            timelock72: launch.timelock72(),
            expectedPerformanceFee: launch.performanceFeeBps(),
            expectedMinIdle: launch.minIdle(),
            expectedMinIdleBps: launch.minIdleBps()
        });
    }

    function _deployAndMatch() internal {
        ChainConfig.Config memory cfg = ChainConfig.current();
        assertEq(cfg.vaultFactory, YearnV311.FACTORY);
        assertEq(cfg.tokenizedStrategy, YearnV311.TOKENIZED_STRATEGY);
        YearnV311.deployPublished(
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.init.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.init.hex"))
        );
        YearnV311.assertRuntimeBytes(
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/factory.runtime.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/original.runtime.hex")),
            vm.parseBytes(vm.readFile("./deployments/yearn-v311/strategy.runtime.hex"))
        );
        assertEq(IYearnFactoryGov(YearnV311.FACTORY).governance(), YearnV311.PUBLISHED_GOVERNANCE);
    }

    function _userPath(VeriYieldLaunch launch, address allocator, address usdc, address safe) internal {
        address user = makeAddr("user");
        _fund(usdc, user, 20e6);
        vm.startPrank(user);
        IERC20(usdc).approve(launch.vault(), 20e6);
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
        _feeMint(reporter, strategy, safe, usdc);
        vm.startPrank(user);
        IYearnVault(vault).redeem(shares, user, user, 10);
        vm.stopPrank();
        assertEq(IYearnVault(vault).balanceOf(user), 0);
        assertGt(IERC20(usdc).balanceOf(user), 0);
    }

    function _feeMint(address reporter, address strategy, address safe, address usdc) internal {
        uint256 feeSharesBefore = IERC20(strategy).balanceOf(safe);
        _fund(usdc, strategy, 2e6);
        vm.prank(reporter);
        (uint256 profit,) = IStrategyControl(strategy).report();
        assertGt(profit, 0);
        assertEq(IStrategyControl(strategy).performanceFee(), 800);
        assertEq(IStrategyControl(strategy).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(IStrategyControl(strategy).performanceFeeRecipient(), safe);
        assertGt(IERC20(strategy).balanceOf(safe), feeSharesBefore);
    }

    function _fund(address token, address to, uint256 amount) internal {
        deal(token, to, amount);
        if (IERC20(token).balanceOf(to) < amount) {
            revert("fund");
        }
    }
}

contract YearnReadyProbe {
    function check() external view {
        MainnetReadiness.requireYearnReady();
    }
}
