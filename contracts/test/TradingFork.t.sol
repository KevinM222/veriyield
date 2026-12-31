// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";
import {VeriYieldBoundedTradingStrategy} from "../src/VeriYieldBoundedTradingStrategy.sol";
import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {DeployFreshStack} from "../script/DeployFreshStack.s.sol";
import {SeedSepoliaUniPool} from "../script/SeedSepoliaUniPool.s.sol";

interface IForkFactory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
}

interface IForkPool {
    function slot0()
        external
        view
        returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool);
    function liquidity() external view returns (uint128);
}

/// @notice Base Sepolia address checks. eth_call against the public RPC. No broadcast.
contract SepoliaTradingAddressTest is Test {
    /// @dev Fixed Base Sepolia block where both pools are still more than 100 bps off the oracle.
    uint256 internal constant POOL_PIN = 78_830_554;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), POOL_PIN);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        assertEq(block.number, POOL_PIN);
    }

    function test_routerWethAndFeedsMatchThePinnedAddresses() public view {
        assertGt(TestnetConstants.SWAP_ROUTER_02.code.length, 0, "router");
        assertGt(TestnetConstants.UNISWAP_V3_FACTORY.code.length, 0, "factory");
        assertGt(TestnetConstants.UNISWAP_POSITION_MANAGER.code.length, 0, "position manager");
        assertEq(IERC20Metadata(TestnetConstants.WETH).symbol(), "WETH");
        assertEq(IERC20Metadata(TestnetConstants.WETH).decimals(), 18);
        assertEq(IERC20Metadata(TestnetConstants.USDC).symbol(), "USDC");
        assertEq(IERC20Metadata(TestnetConstants.USDC).decimals(), 6);
        assertEq(IAggregatorV3(TestnetConstants.ETH_USD_FEED).decimals(), 8);
        assertEq(IAggregatorV3(TestnetConstants.USDC_USD_FEED).decimals(), 8);
        assertEq(IAggregatorV3(TestnetConstants.ETH_USD_FEED).description(), "ETH / USD");
        assertEq(IAggregatorV3(TestnetConstants.USDC_USD_FEED).description(), "USDC / USD");

        (, int256 eth,, uint256 ethAt,) = IAggregatorV3(TestnetConstants.ETH_USD_FEED).latestRoundData();
        (, int256 usd,, uint256 usdAt,) = IAggregatorV3(TestnetConstants.USDC_USD_FEED).latestRoundData();
        assertGt(eth, 0);
        assertGt(usd, 0);
        assertGt(ethAt, 0);
        assertGt(usdAt, 0);
    }

    function test_existingPoolsAreFarEnoughThatTheGuardWouldRejectThem() public view {
        uint256 oracle = _oracleUsdcPerEth();
        uint256 off500 = _off(500, oracle);
        uint256 off3000 = _off(3000, oracle);
        // Both pools are outside the fresh-stack 100 bps slippage guard, so a
        // trade would revert. The 0.05% pool was more than 50% off the oracle
        // through 31 Dec 2026 and has since moved inside that 50% line. The
        // 0.30% pool moved inside that line on 16 Dec 2026.
        assertGt(off500, 100, "0.05% pool");
        assertGt(off3000, 100, "0.30% pool");
    }

    function _off(uint24 fee, uint256 oracle) internal view returns (uint256) {
        address pool = IForkFactory(TestnetConstants.UNISWAP_V3_FACTORY)
            .getPool(TestnetConstants.WETH, TestnetConstants.USDC, fee);
        assertTrue(pool != address(0));
        (uint160 sqrtP,,,,,,) = IForkPool(pool).slot0();
        // Same quote as SeedSepoliaUniPool. mulDiv avoids a uint256 overflow
        // when the live 0.05% pool sqrt price is above 2^128.
        uint256 quoted = Math.mulDiv(uint256(sqrtP), uint256(sqrtP) * 1e18, uint256(1) << 192);
        uint256 gap = quoted > oracle ? quoted - oracle : oracle - quoted;
        return gap * 10_000 / oracle;
    }

    function _oracleUsdcPerEth() internal view returns (uint256) {
        (, int256 eth,,,) = IAggregatorV3(TestnetConstants.ETH_USD_FEED).latestRoundData();
        (, int256 usd,,,) = IAggregatorV3(TestnetConstants.USDC_USD_FEED).latestRoundData();
        return uint256(eth) * 1e6 / uint256(usd);
    }
}

/// @notice The seed script refuses a broadcast and reports the unusable 0.05% pool.
contract SepoliaPoolSeedTest is Test {
    /// @dev Same pin as the pool-deviation check, so live drift cannot flip the assertion.
    uint256 internal constant POOL_PIN = 78_830_554;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), POOL_PIN);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        assertEq(block.number, POOL_PIN);
    }

    function test_seedScriptRefusesBroadcastAndDoesNotTouchTheBadPool() public {
        SeedSepoliaUniPool script = new SeedSepoliaUniPool();
        vm.expectRevert(SeedSepoliaUniPool.BroadcastRefused.selector);
        script.runAs(true);

        script.run();
        assertFalse(script.seeded());
        assertTrue(script.poolUnusable());
        assertGt(script.deviationBps(), 100);
        assertGt(script.oracleSqrtPriceX96(), 0);
        assertEq(script.pool().code.length > 0, true);
    }

    function test_sqrtPriceIsWithinOnePercentOfTheOracle() public {
        uint256 ethUsd = 1_421.54e8;
        uint256 usdcUsd = 0.9999e8;
        uint160 sqrtP = new SeedSepoliaUniPool().sqrtPriceX96(ethUsd, usdcUsd);
        uint256 quoted = Math.mulDiv(uint256(sqrtP), uint256(sqrtP) * 1e18, uint256(1) << 192);
        uint256 oracle = ethUsd * 1e6 / usdcUsd;
        uint256 gap = quoted > oracle ? quoted - oracle : oracle - quoted;
        assertLt(gap * 10_000 / oracle, 100);
    }
}

/// @notice A real USDC/WETH swap on a Base mainnet fork. Sepolia pools are too
/// far from the oracle for the guard, so the swap is rehearsed here.
contract MainnetTradingSwapTest is BaseMainnetFork {
    function test_swapAndFlattenOnTheMainnetPool() public {
        if (!_selectBaseMainnet(BASE_MAINNET_PIN)) {
            vm.skip(true);
            return;
        }
        assertEq(block.chainid, BaseConstants.CHAIN_ID);
        assertGt(BaseConstants.SWAP_ROUTER_02.code.length, 0, "router");
        address pool = IForkFactory(BaseConstants.UNISWAP_V3_FACTORY)
            .getPool(BaseConstants.WETH, BaseConstants.USDC, 500);
        assertGt(pool.code.length, 0, "pool");
        assertGt(IForkPool(pool).liquidity(), 0, "liquidity");

        VeriYieldBoundedTradingStrategy book = _book();

        uint256 depositAmount = 1_000e6;
        uint256 amount = 100e6;
        deal(BaseConstants.USDC, address(this), depositAmount);
        IERC20(BaseConstants.USDC).approve(address(book), depositAmount);
        book.deposit(depositAmount, address(this));
        uint256 out = book.executeTrade(
            keccak256("mainnet"), BaseConstants.USDC, BaseConstants.WETH, amount, 0, 500, block.timestamp
        );
        assertGt(out, 0);
        assertGt(IERC20(BaseConstants.WETH).balanceOf(address(book)), 0);
        assertEq(IERC20(BaseConstants.USDC).allowance(address(book), BaseConstants.SWAP_ROUTER_02), 0);
        assertGt(book.estimatedAssets(), amount * 98 / 100);

        uint256 back = book.flattenToUSDC(keccak256("flat"), BaseConstants.WETH, 0, 500, block.timestamp);
        assertGt(back, amount * 98 / 100);
        assertEq(IERC20(BaseConstants.WETH).balanceOf(address(book)), 0);
    }

    function _book() internal returns (VeriYieldBoundedTradingStrategy) {
        return new VeriYieldBoundedTradingStrategy(_init(), _swapLimits());
    }

    function _init() internal view returns (VeriYieldBoundedTradingStrategy.Init memory init) {
        init.vault = address(this);
        init.usdc = BaseConstants.USDC;
        init.weth = BaseConstants.WETH;
        init.router = BaseConstants.SWAP_ROUTER_02;
        init.ethUsdFeed = BaseConstants.ETH_USD_FEED;
        init.usdcUsdFeed = BaseConstants.USDC_USD_FEED;
        init.guardianModule = address(this);
        init.timelock = address(this);
        init.trader = address(this);
    }

    function _swapLimits() internal pure returns (VeriYieldBoundedTradingStrategy.Limits memory limits) {
        limits.maxTradeAbs = 1_000e6;
        limits.turnoverAbs = 5_000e6;
        limits.maxExposureBps = 8_000;
        limits.cooldown = 0;
        limits.maxSlippageBps = 100;
        limits.maxDrawdownBps = 5_000;
        limits.ethStaleAfter = 1 days;
        limits.usdcStaleAfter = 2 days;
    }

    function twoKeyShutdown() external pure returns (bool) {
        return true;
    }

    function requiresLooseningConfirm() external pure returns (bool) {
        return false;
    }
}

/// @notice Full fresh stack on a Base Sepolia fork, owned by a threshold-2 Safe.
contract FreshStackForkTest is Test {
    function test_safeOwnedStackEnablesTwoKeyAndConfirmsShutdown() public {
        DeployFreshStack script = new DeployFreshStack();
        vm.expectRevert(DeployFreshStack.BroadcastRefused.selector);
        script.runAs(true);

        // Test-only tuple. The receiver constructor rejects the script placeholders.
        vm.setEnv("CRE_RECEIVER_WORKFLOW_ID", "0x3333333333333333333333333333333333333333333333333333333333333333");
        vm.setEnv("CRE_RECEIVER_WORKFLOW_NAME", "ci-dry-run-receiver");
        vm.setEnv("CRE_RECEIVER_WORKFLOW_OWNER", "0x3333333333333333333333333333333333333333");
        script.run();
        assertTrue(script.usedRealSafe());
        assertEq(script.safeThreshold(), 2);
        assertGt(script.ownerSafe().code.length, 0);
        assertEq(script.tradingCapBps(), 1_500);
        assertEq(script.tradingMaxLoss(), 100);
        assertTrue(script.singleSigBlocked());
        assertTrue(script.twoKeyFromSafe());
        assertTrue(script.shutdownConfirmed());
        assertTrue(script.depositsClosed());
        assertTrue(script.receiverIsTrader());
        assertTrue(script.receiverIsAllocator());
        assertGt(script.creReceiver().code.length, 0);
        VeriYieldCreReceiver wired = VeriYieldCreReceiver(payable(script.creReceiver()));
        assertFalse(wired.isForwarder(0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5));
        assertTrue(wired.isForwarder(0xF8344CFd5c43616a4366C34E3EEE75af79a74482));
        assertTrue(wired.isForwarder(TestnetConstants.CRE_FORWARDER));
        assertFalse(wired.isForwarder(TestnetConstants.CRE_SIM_FORWARDER));
    }
}
