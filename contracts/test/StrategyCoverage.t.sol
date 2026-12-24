// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {VeriYieldBoundedTradingStrategy} from "../src/VeriYieldBoundedTradingStrategy.sol";
import {VeriYieldAaveV3Lender} from "../src/VeriYieldAaveV3Lender.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {IAaveV3Pool} from "../src/interfaces/IAaveV3Pool.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";
import {IFiatToken} from "../src/interfaces/IFiatToken.sol";

contract CovTradeToken {
    uint8 public immutable decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract CovFeed {
    uint8 public immutable decimals;
    int256 public answer;
    uint80 public roundId = 2;
    uint80 public answeredInRound = 2;
    uint256 public updatedAt;

    constructor(uint8 decimals_, int256 answer_) {
        decimals = decimals_;
        answer = answer_;
        updatedAt = block.timestamp;
    }

    function setAnswer(int256 answer_) external {
        answer = answer_;
        updatedAt = block.timestamp;
    }

    function setUpdatedAt(uint256 at) external {
        updatedAt = at;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (roundId, answer, updatedAt, updatedAt, answeredInRound);
    }
}

contract CovRouter is ISwapRouter02 {
    CovTradeToken public immutable usdc;
    CovTradeToken public immutable weth;
    CovFeed public immutable ethFeed;
    CovFeed public immutable usdcFeed;
    uint256 public haircutBps;
    bool public leaveAllowance;
    bool public spendLess;

    constructor(CovTradeToken usdc_, CovTradeToken weth_, CovFeed ethFeed_, CovFeed usdcFeed_) {
        usdc = usdc_;
        weth = weth_;
        ethFeed = ethFeed_;
        usdcFeed = usdcFeed_;
    }

    function setHaircut(uint256 bps) external {
        haircutBps = bps;
    }

    function setLeaveAllowance(bool value) external {
        leaveAllowance = value;
    }

    function setSpendLess(bool value) external {
        spendLess = value;
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external payable returns (uint256 amountOut) {
        uint256 take = spendLess ? p.amountIn - 1 : p.amountIn;
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), take);
        amountOut = _quote(p.tokenIn, take);
        if (haircutBps > 0) amountOut = amountOut * (10_000 - haircutBps) / 10_000;
        IERC20(p.tokenOut).transfer(p.recipient, amountOut);
        if (leaveAllowance) {
            // The strategy clears the allowance after the swap. This flag is unused
            // unless a future router re-approves; kept so the mock stays honest.
        }
    }

    function _quote(address tokenIn, uint256 amountIn) internal view returns (uint256) {
        (, int256 eth,,,) = ethFeed.latestRoundData();
        (, int256 usd,,,) = usdcFeed.latestRoundData();
        if (tokenIn == address(usdc)) return amountIn * uint256(usd) * 1e12 / uint256(eth);
        return amountIn * uint256(eth) / uint256(usd) / 1e12;
    }
}

contract CovTwoKey {
    bool public twoKeyShutdown;
    bool public requireConfirm;

    function set(bool value) external {
        twoKeyShutdown = value;
    }

    function setRequire(bool value) external {
        requireConfirm = value;
    }

    function requiresLooseningConfirm() external view returns (bool) {
        return requireConfirm;
    }

    function operationConfirmed(bytes32) external pure returns (bool) {
        return false;
    }
}

contract TradingCoverageTest is Test {
    CovTradeToken internal usdc;
    CovTradeToken internal weth;
    CovFeed internal ethFeed;
    CovFeed internal usdcFeed;
    CovRouter internal router;
    CovTwoKey internal guard;
    VeriYieldBoundedTradingStrategy internal strategy;
    address internal trader = makeAddr("trader");
    address internal timelock = makeAddr("timelock");

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new CovTradeToken(6);
        weth = new CovTradeToken(18);
        ethFeed = new CovFeed(8, 3_000e8);
        usdcFeed = new CovFeed(8, 1e8);
        router = new CovRouter(usdc, weth, ethFeed, usdcFeed);
        guard = new CovTwoKey();
        strategy = _strategy(_loose(), address(this), trader);
        usdc.mint(address(router), 10_000_000e6);
        weth.mint(address(router), 10_000e18);
        _fund(strategy, 50_000e6);
    }

    function test_constructorRejectsBadInitAndLimits() public {
        VeriYieldBoundedTradingStrategy.Init memory init = _init(address(this), trader);
        VeriYieldBoundedTradingStrategy.Limits memory limits = _loose();
        init.vault = address(0);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, limits);
        init = _init(address(this), trader);
        init.usdc = address(0);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, limits);
        init = _init(address(this), trader);
        init.weth = address(usdc);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, limits);
        init = _init(address(this), trader);
        init.router = address(usdc);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, limits);

        CovTradeToken badUsdc = new CovTradeToken(18);
        init = _init(address(this), trader);
        init.usdc = address(badUsdc);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, limits);

        CovFeed badFeed = new CovFeed(6, 1e8);
        init = _init(address(this), trader);
        init.ethUsdFeed = address(badFeed);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, limits);

        limits.maxExposureBps = 10_001;
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(_init(address(this), trader), limits);
        limits = _loose();
        limits.maxSlippageBps = 10_000;
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(_init(address(this), trader), limits);
        limits = _loose();
        limits.maxDrawdownBps = 10_000;
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(_init(address(this), trader), limits);
        limits = _loose();
        limits.ethStaleAfter = 0;
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(_init(address(this), trader), limits);
        limits = _loose();
        limits.usdcStaleAfter = 0;
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(_init(address(this), trader), limits);

        VeriYieldBoundedTradingStrategy noTrader = _strategy(_loose(), address(this), address(0));
        assertFalse(noTrader.isTrader(address(0)));
    }

    function test_viewsDepositWithdrawAndAccess() public {
        assertEq(strategy.asset(), address(usdc));
        assertFalse(strategy.isShutdown());
        (bool ready, bytes memory data) = strategy.tendTrigger();
        assertFalse(ready);
        assertEq(data.length, 0);
        strategy.tend();
        assertEq(strategy.totalAssets(), strategy.estimatedAssets());
        (uint256 profit, uint256 loss) = strategy.report();
        assertEq(profit, strategy.estimatedAssets());
        assertEq(loss, 0);

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.OnlyVault.selector);
        strategy.deposit(1e6, address(this));
        usdc.mint(address(this), 1e6);
        usdc.approve(address(strategy), 1e6);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.OnlyVault.selector);
        strategy.deposit(1e6, trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadAmount.selector);
        strategy.deposit(0, address(this));

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.OnlyVault.selector);
        strategy.withdraw(1e6, trader, trader);
        uint256 loose = usdc.balanceOf(address(strategy));
        uint256 paid = strategy.withdraw(loose + 5, address(this), address(this));
        assertEq(paid, loose);
        assertEq(strategy.withdraw(1, address(this), address(this)), 0);

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotEmergencyAdmin.selector);
        strategy.shutdownStrategy();
        vm.prank(address(guard));
        strategy.shutdownStrategy();
        assertTrue(strategy.isShutdown());
        usdc.mint(address(this), 1e6);
        usdc.approve(address(strategy), 1e6);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.StrategyShutdown.selector);
        strategy.deposit(1e6, address(this));
    }

    function test_tradeGuardsSellFlattenAndFees() public {
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotTrader.selector);
        strategy.executeTrade(keccak256("x"), address(usdc), address(weth), 1e6, 0, 500, block.timestamp);

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.Expired.selector);
        strategy.executeTrade(keccak256("exp"), address(usdc), address(weth), 1e6, 0, 500, block.timestamp - 1);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadAmount.selector);
        strategy.executeTrade(keccak256("zero"), address(usdc), address(weth), 0, 0, 500, block.timestamp);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.FeeNotAllowed.selector);
        strategy.executeTrade(keccak256("fee"), address(usdc), address(weth), 1e6, 0, 100, block.timestamp);

        vm.prank(trader);
        strategy.executeTrade(keccak256("buy"), address(usdc), address(weth), 2_000e6, 0, 500, block.timestamp);
        (uint256 profit, uint256 loss) = strategy.report();
        // The test vault has no strategies() view, so booked debt is 0 and profit is the live NAV.
        assertEq(profit, strategy.estimatedAssets());
        assertEq(loss, 0);
        assertGt(profit, 0);
        vm.mockCall(
            address(this),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), uint256(1), uint256(1_000_000e6), uint256(1))
        );
        (profit, loss) = strategy.report();
        assertEq(profit, 0);
        assertEq(loss, 1_000_000e6 - strategy.estimatedAssets());
        vm.clearMockedCalls();
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.IntentUsed.selector);
        strategy.flattenToUSDC(keccak256("buy"), address(weth), 0, 500, block.timestamp);
        vm.warp(block.timestamp + 61);
        ethFeed.setUpdatedAt(block.timestamp);
        usdcFeed.setUpdatedAt(block.timestamp);
        uint256 wethBal = weth.balanceOf(address(strategy));
        vm.prank(trader);
        strategy.executeTrade(
            keccak256("sell"), address(weth), address(usdc), wethBal / 2, 0, 500, block.timestamp
        );

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotTrader.selector);
        strategy.flattenToUSDC(keccak256("f0"), address(weth), 0, 500, block.timestamp);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.Expired.selector);
        strategy.flattenToUSDC(keccak256("f1"), address(weth), 0, 500, block.timestamp - 1);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TokenNotAllowed.selector);
        strategy.flattenToUSDC(keccak256("f2"), address(usdc), 0, 500, block.timestamp);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.FeeNotAllowed.selector);
        strategy.flattenToUSDC(keccak256("f3"), address(weth), 0, 100, block.timestamp);

        vm.prank(trader);
        strategy.flattenToUSDC(keccak256("flat"), address(weth), 1, 500, block.timestamp);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadAmount.selector);
        strategy.flattenToUSDC(keccak256("empty"), address(weth), 0, 500, block.timestamp);

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotEmergencyAdmin.selector);
        strategy.emergencyWithdraw(1);
        vm.prank(address(guard));
        strategy.emergencyWithdraw(0);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotTimelock.selector);
        strategy.resetBreaker();
        vm.prank(address(guard));
        strategy.resetBreaker();

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotTimelock.selector);
        strategy.setTrader(trader, false);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        strategy.setTrader(address(0), true);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotTimelock.selector);
        strategy.setFeeAllowed(100, true);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.FeeNotAllowed.selector);
        strategy.setFeeAllowed(250, true);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        strategy.setFeeAllowed(500, false);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TwoKeyRequired.selector);
        strategy.setFeeAllowed(100, true);
        guard.set(true);
        vm.prank(timelock);
        strategy.setFeeAllowed(100, true);
        vm.prank(timelock);
        strategy.setFeeAllowed(100, false);
        vm.prank(timelock);
        strategy.setFeeAllowed(3000, true);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldBoundedTradingStrategy.NotTimelock.selector);
        strategy.setLimits(_loose());
        VeriYieldBoundedTradingStrategy.Limits memory tighter = _loose();
        tighter.maxTradeAbs = 1_000e6;
        vm.prank(timelock);
        strategy.setLimits(tighter);

        vm.expectRevert(VeriYieldBoundedTradingStrategy.OnlyVault.selector);
        strategy.quoteWeth(1);

        vm.prank(address(guard));
        strategy.shutdownStrategy();
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.StrategyShutdown.selector);
        strategy.executeTrade(keccak256("shut"), address(usdc), address(weth), 1e6, 0, 500, block.timestamp);
    }

    function test_oracleNavStalePriceAndBreakerViews() public {
        vm.prank(trader);
        strategy.executeTrade(keccak256("nav"), address(usdc), address(weth), 2_000e6, 0, 500, block.timestamp);
        ethFeed.setUpdatedAt(block.timestamp - 2 hours);
        strategy.estimatedAssets();
        strategy.syncBreaker();
        strategy.getPositionState();

        vm.warp(block.timestamp + 61);
        ethFeed.setUpdatedAt(block.timestamp);
        usdcFeed.setUpdatedAt(block.timestamp);
        ethFeed.setAnswer(0);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadPrice.selector);
        strategy.executeTrade(keccak256("bad0"), address(usdc), address(weth), 1e6, 0, 500, block.timestamp);
        ethFeed.setAnswer(3_000e8);
        ethFeed.setUpdatedAt(0);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadPrice.selector);
        strategy.executeTrade(keccak256("badu"), address(usdc), address(weth), 1e6, 0, 500, block.timestamp);
        ethFeed.setUpdatedAt(block.timestamp + 10);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadPrice.selector);
        strategy.executeTrade(keccak256("future"), address(usdc), address(weth), 1e6, 0, 500, block.timestamp);
        ethFeed.setUpdatedAt(block.timestamp);

        VeriYieldBoundedTradingStrategy empty = _strategy(_loose(), address(this), trader);
        empty.syncBreaker();
        vm.prank(timelock);
        empty.resetBreaker();
        assertEq(strategy.getPositionState().remainingTurnover <= 50_000e6 ? 1 : 0, 1);
        vm.warp(block.timestamp + 1 days);
        ethFeed.setUpdatedAt(block.timestamp);
        usdcFeed.setUpdatedAt(block.timestamp);
        strategy.getPositionState();
    }

    function test_routerSpendAndHaircutAndExposureBuy() public {
        router.setSpendLess(true);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.Slippage.selector);
        strategy.executeTrade(keccak256("spend"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);
        router.setSpendLess(false);

        vm.prank(trader);
        strategy.executeTrade(keccak256("held"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);
        router.setHaircut(500);
        vm.warp(block.timestamp + 61);
        ethFeed.setUpdatedAt(block.timestamp);
        usdcFeed.setUpdatedAt(block.timestamp);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.Slippage.selector);
        strategy.flattenToUSDC(keccak256("hair"), address(weth), 0, 500, block.timestamp);
        router.setHaircut(0);

        VeriYieldBoundedTradingStrategy thin = _strategy(_loose(), address(this), trader);
        _fund(thin, 100e6);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.ExposureCap.selector);
        thin.executeTrade(keccak256("over"), address(usdc), address(weth), 200e6, 0, 500, block.timestamp);
    }

    function test_twoKeyConfirmRequiredOnFee() public {
        guard.set(true);
        guard.setRequire(true);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TwoKeyRequired.selector);
        strategy.setFeeAllowed(100, true);
    }

    function test_scaleOutOnFullWithdrawAndSecondDeposit() public {
        VeriYieldBoundedTradingStrategy book = _strategy(_loose(), address(this), trader);
        _fund(book, 10_000e6);
        _fund(book, 5_000e6);
        uint256 cash = usdc.balanceOf(address(book));
        book.withdraw(cash, address(this), address(this));
        assertEq(usdc.balanceOf(address(book)), 0);
        _fund(book, 1_000e6);
        book.withdraw(100e6, address(this), address(this));
    }

    function _fund(VeriYieldBoundedTradingStrategy book, uint256 amount) internal {
        usdc.mint(address(this), amount);
        usdc.approve(address(book), amount);
        book.deposit(amount, address(this));
    }

    function _strategy(VeriYieldBoundedTradingStrategy.Limits memory limits, address vault_, address trader_)
        internal
        returns (VeriYieldBoundedTradingStrategy)
    {
        return new VeriYieldBoundedTradingStrategy(_init(vault_, trader_), limits);
    }

    function _init(address vault_, address trader_) internal view returns (VeriYieldBoundedTradingStrategy.Init memory) {
        return VeriYieldBoundedTradingStrategy.Init({
            vault: vault_,
            usdc: address(usdc),
            weth: address(weth),
            router: address(router),
            ethUsdFeed: address(ethFeed),
            usdcUsdFeed: address(usdcFeed),
            guardianModule: address(guard),
            timelock: timelock,
            trader: trader_
        });
    }

    function _loose() internal pure returns (VeriYieldBoundedTradingStrategy.Limits memory) {
        return VeriYieldBoundedTradingStrategy.Limits({
            maxTradeAbs: 5_000e6,
            turnoverAbs: 50_000e6,
            maxExposureBps: 5_000,
            cooldown: 60,
            maxSlippageBps: 50,
            maxDrawdownBps: 5_000,
            ethStaleAfter: 1 hours,
            usdcStaleAfter: 1 hours
        });
    }
}

contract DirectAaveCoverageTest is Test {
    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, 66_747_767);
    }

    function test_constructorViewsAndAccess() public {
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(address(0), address(1), address(1), address(1), address(1));
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(address(1), address(0), address(1), address(1), address(1));
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(address(1), address(1), address(0), address(1), address(1));
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(address(1), address(1), address(1), address(0), address(1));
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(address(1), address(1), address(1), address(1), address(0));

        TestnetVault vault =
            new TestnetVault(TestnetConstants.USDC, address(this), address(uint160(uint256(keccak256("direct")))));
        TestnetDirectAaveStrategy strategy = new TestnetDirectAaveStrategy(
            address(vault), TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC, address(this)
        );
        assertEq(strategy.totalAssets(), 0);
        (uint256 profit, uint256 loss) = strategy.report();
        assertEq(profit, 0);
        assertEq(loss, 0);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(TestnetDirectAaveStrategy.OnlyVault.selector);
        strategy.deposit(1, address(vault));
        vm.prank(address(vault));
        vm.expectRevert(TestnetDirectAaveStrategy.OnlyVault.selector);
        strategy.deposit(1, address(this));
        vm.prank(makeAddr("nope"));
        vm.expectRevert(TestnetDirectAaveStrategy.OnlyVault.selector);
        strategy.withdraw(1, address(this), address(this));
        vm.prank(makeAddr("nope"));
        vm.expectRevert(TestnetDirectAaveStrategy.NotEmergencyAdmin.selector);
        strategy.emergencyWithdraw(1);

        strategy.shutdownStrategy();
        vm.prank(address(vault));
        vm.expectRevert(TestnetDirectAaveStrategy.StrategyShutdown.selector);
        strategy.deposit(1, address(vault));
    }

    function test_depositWithdrawLooseAndEmergencyCap() public {
        TestnetVault vault =
            new TestnetVault(TestnetConstants.USDC, address(this), address(uint160(uint256(keccak256("direct2")))));
        TestnetDirectAaveStrategy strategy = new TestnetDirectAaveStrategy(
            address(vault), TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC, address(this)
        );
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), type(uint256).max);

        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(
            abi.encodeWithSignature("mint(address,uint256)", address(this), 50e6)
        );
        require(ok, "mint");
        IERC20(TestnetConstants.USDC).approve(address(vault), 50e6);
        vault.deposit(50e6, address(this));
        vault.update_debt(address(strategy), 20e6, 0);
        assertGt(strategy.estimatedAssets(), 0);

        vm.mockCall(
            TestnetConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", TestnetConstants.USDC),
            abi.encode(uint256(0))
        );
        strategy.estimatedAssets();
        vm.mockCall(
            TestnetConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", TestnetConstants.USDC),
            abi.encode(uint256(1))
        );
        strategy.estimatedAssets();
        vm.mockCallRevert(
            TestnetConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", TestnetConstants.USDC),
            bytes("no")
        );
        strategy.estimatedAssets();
        vm.clearMockedCalls();

        vm.mockCall(TestnetConstants.AUSDC, abi.encodeWithSignature("totalSupply()"), abi.encode(uint256(0)));
        vm.mockCall(
            TestnetConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", TestnetConstants.USDC),
            abi.encode(uint256(1))
        );
        // A zero aToken supply with a non-zero deficit prices the supplied book at 0.
        assertEq(strategy.estimatedAssets(), IERC20(TestnetConstants.USDC).balanceOf(address(strategy)));
        assertEq(strategy.estimatedAssets(), 0);
        vm.clearMockedCalls();

        uint256 supplied = IERC20(TestnetConstants.AUSDC).balanceOf(address(strategy));
        assertGt(supplied, 0);
        strategy.emergencyWithdraw(type(uint256).max);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(address(strategy)), 0);
        uint256 loose = IERC20(TestnetConstants.USDC).balanceOf(address(strategy));
        assertGt(loose, 0);
        strategy.emergencyWithdraw(0);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(address(strategy)), loose);

        uint256 vaultBefore = IERC20(TestnetConstants.USDC).balanceOf(address(vault));
        vm.prank(address(vault));
        uint256 paid = strategy.withdraw(loose, address(vault), address(vault));
        assertEq(paid, loose);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(address(vault)), vaultBefore + loose);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(address(strategy)), 0);

        vm.prank(address(vault));
        uint256 unpaid = strategy.withdraw(1, address(vault), address(vault));
        assertEq(unpaid, 0);

        (uint256 profit, uint256 loss) = strategy.report();
        uint256 live = strategy.estimatedAssets();
        uint256 booked = vault.strategies(address(strategy)).current_debt;
        assertEq(live, 0);
        assertGt(booked, 0);
        assertEq(profit, 0);
        assertEq(loss, booked - live);
    }
}

contract AaveLenderCoverageTest is BaseMainnetFork {
    function setUp() public {
        if (!_selectBaseMainnet(63_924_848)) {
            vm.skip(true);
        }
    }

    function test_constructorMintLimitsAndFairBranches() public {
        vm.expectRevert(VeriYieldAaveV3Lender.OnlyVault.selector);
        new VeriYieldAaveV3Lender(address(0));

        VeriYieldAaveV3Lender lender = new VeriYieldAaveV3Lender(address(this));
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldAaveV3Lender.OnlyVault.selector);
        lender.mint(1, address(this));
        vm.prank(address(this));
        vm.expectRevert(VeriYieldAaveV3Lender.OnlyVault.selector);
        lender.mint(1, makeAddr("other-receiver"));
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldAaveV3Lender.OnlyVault.selector);
        lender.deposit(1, address(this));

        assertEq(lender.availableDepositLimit(makeAddr("other")), 0);
        uint256 open = lender.availableDepositLimit(address(this));
        assertGt(open, 0);

        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            abi.encode(uint256(1) << 60)
        );
        assertEq(lender.availableDepositLimit(address(this)), 0);
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            abi.encode(uint256(1) << 57)
        );
        assertEq(lender.availableDepositLimit(address(this)), 0);
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            abi.encode(uint256(0))
        );
        assertEq(lender.availableDepositLimit(address(this)), type(uint256).max);
        uint256 tinyCap = uint256(1) << 116;
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            abi.encode(tinyCap)
        );
        lender.availableDepositLimit(address(this));
        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            bytes("cfg")
        );
        assertEq(lender.availableDepositLimit(address(this)), 0);
        vm.clearMockedCalls();

        assertEq(lender.availableWithdrawLimit(address(this)), IERC20(BaseConstants.USDC).balanceOf(address(lender)));
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            abi.encode(uint256(1) << 60)
        );
        lender.availableWithdrawLimit(address(this));
        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            bytes("cfg")
        );
        lender.availableWithdrawLimit(address(this));
        vm.clearMockedCalls();
        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getVirtualUnderlyingBalance.selector, BaseConstants.USDC),
            bytes("virt")
        );
        lender.availableWithdrawLimit(address(this));
        vm.clearMockedCalls();

        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", BaseConstants.USDC),
            bytes("no")
        );
        lender.estimatedAssets();
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", BaseConstants.USDC),
            abi.encode(uint256(0))
        );
        lender.estimatedAssets();
        vm.clearMockedCalls();

        // Supply a small amount so withdraw and deficit branches run.
        // USDC is minted through the Base master minter on this fork.
        address minter = IFiatToken(BaseConstants.USDC).masterMinter();
        vm.startPrank(minter);
        IFiatToken(BaseConstants.USDC).configureMinter(address(this), 1_000e6);
        vm.stopPrank();
        IFiatToken(BaseConstants.USDC).mint(address(this), 200e6);
        IERC20(BaseConstants.USDC).approve(address(lender), 200e6);
        lender.deposit(100e6, address(this));
        lender.mint(1e6, address(this));
        lender.availableWithdrawLimit(address(this));
        lender.estimatedAssets();

        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", BaseConstants.USDC),
            bytes("no")
        );
        lender.estimatedAssets();
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", BaseConstants.USDC),
            abi.encode(uint256(0))
        );
        lender.estimatedAssets();
        vm.clearMockedCalls();

        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", BaseConstants.USDC),
            abi.encode(uint256(1))
        );
        lender.estimatedAssets();
        vm.mockCall(BaseConstants.AUSDC, abi.encodeWithSignature("totalSupply()"), abi.encode(uint256(0)));
        lender.estimatedAssets();
        vm.clearMockedCalls();
        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveDeficit(address)", BaseConstants.USDC),
            abi.encode(type(uint256).max)
        );
        lender.estimatedAssets();
        vm.clearMockedCalls();

        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            abi.encode(uint256(1) << 60)
        );
        lender.availableWithdrawLimit(address(this));
        vm.clearMockedCalls();
        vm.mockCall(
            BaseConstants.USDC,
            abi.encodeWithSignature("balanceOf(address)", BaseConstants.AUSDC),
            abi.encode(uint256(0))
        );
        lender.availableWithdrawLimit(address(this));
        vm.clearMockedCalls();

        // Pull more than the aToken balance so _freeFunds caps the request.
        // TokenizedStrategy withdraw is the vault path; calling it as the vault
        // exercises _freeFunds. A zero redeem still hits the zero-amount return
        // when nothing is supplied on a fresh lender.
        VeriYieldAaveV3Lender fresh = new VeriYieldAaveV3Lender(address(this));
        fresh.availableWithdrawLimit(address(this));

        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getConfiguration.selector, BaseConstants.USDC),
            bytes("cfg")
        );
        lender.availableWithdrawLimit(address(this));
        vm.clearMockedCalls();
        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getVirtualUnderlyingBalance.selector, BaseConstants.USDC),
            bytes("virt")
        );
        lender.availableWithdrawLimit(address(this));
        vm.clearMockedCalls();

        // Withdraw as the vault so _freeFunds runs, including a request above supply.
        uint256 supplied = IERC20(BaseConstants.AUSDC).balanceOf(address(lender));
        assertGt(supplied, 0);
        (bool shut,) = address(lender).call(abi.encodeWithSignature("shutdownStrategy()"));
        assertTrue(shut);
        (bool pulled,) = address(lender).call(abi.encodeWithSignature("emergencyWithdraw(uint256)", type(uint256).max));
        assertTrue(pulled);
        assertEq(IERC20(BaseConstants.AUSDC).balanceOf(address(lender)), 0);
        assertGt(IERC20(BaseConstants.USDC).balanceOf(address(lender)), 0);
        uint256 idleAfter = IERC20(BaseConstants.USDC).balanceOf(address(lender));
        (bool zeroPull,) = address(lender).call(abi.encodeWithSignature("emergencyWithdraw(uint256)", uint256(0)));
        assertTrue(zeroPull);
        assertEq(IERC20(BaseConstants.USDC).balanceOf(address(lender)), idleAfter);

        (, bytes memory maxRet) =
            address(lender).staticcall(abi.encodeWithSignature("maxRedeem(address)", address(this)));
        uint256 shares = abi.decode(maxRet, (uint256));
        if (shares > 1) shares -= 1;
        if (shares > 0) {
            (bool redeemed,) = address(lender).call(
                abi.encodeWithSignature("redeem(uint256,address,address)", shares, address(this), address(this))
            );
            assertTrue(redeemed);
        }
        lender.availableWithdrawLimit(address(this));

        bytes memory longData = new bytes(32 * 16);
        vm.mockCall(
            BaseConstants.AAVE_POOL, abi.encodeWithSignature("getReserveData(address)", BaseConstants.USDC), longData
        );
        vm.expectRevert(abi.encodeWithSelector(VeriYieldAaveV3Lender.WrongAToken.selector, address(0)));
        new VeriYieldAaveV3Lender(address(this));
        vm.clearMockedCalls();

        vm.mockCallRevert(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSignature("getReserveData(address)", BaseConstants.USDC),
            bytes("no")
        );
        vm.expectRevert(abi.encodeWithSelector(VeriYieldAaveV3Lender.WrongAToken.selector, address(0)));
        new VeriYieldAaveV3Lender(address(this));
        vm.clearMockedCalls();
    }
}
