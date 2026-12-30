// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {CreSimThrowaway} from "../src/CreSimThrowaway.sol";
import {VeriYieldBoundedTradingStrategy} from "../src/VeriYieldBoundedTradingStrategy.sol";
import {CreSimGuard} from "../src/libraries/CreSimGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {
    FallbackOnlySimProbe,
    FalseSimProbe,
    LongSimProbe,
    RevertingSimProbe,
    ShortSimProbe,
    TrueSimProbe
} from "./mocks/SimProbes.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

contract TradeToken {
    string public symbol;
    uint8 public immutable decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory symbol_, uint8 decimals_) {
        symbol = symbol_;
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

contract TradeFeed {
    uint8 public constant decimals = 8;
    int256 public answer;
    uint80 public roundId = 2;
    uint80 public answeredInRound = 2;
    uint256 public updatedAt;

    constructor(int256 answer_) {
        answer = answer_;
        updatedAt = block.timestamp;
    }

    function setAnswer(int256 answer_) external {
        answer = answer_;
        updatedAt = block.timestamp;
        roundId++;
        answeredInRound = roundId;
    }

    function setUpdatedAt(uint256 at) external {
        updatedAt = at;
    }

    function setRound(uint80 round, uint80 answered) external {
        roundId = round;
        answeredInRound = answered;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (roundId, answer, updatedAt, updatedAt, answeredInRound);
    }

    function description() external pure returns (string memory) {
        return "mock";
    }
}

contract TwoKeyStub {
    bool public twoKeyShutdown;

    function set(bool value) external {
        twoKeyShutdown = value;
    }

    function requiresLooseningConfirm() external pure returns (bool) {
        return false;
    }

    function operationConfirmed(bytes32) external pure returns (bool) {
        return false;
    }
}

/// @dev Pays the oracle rate, then applies a haircut so the strategy's own
/// slippage check is what rejects a bad fill. It does not enforce amountOutMinimum.
contract MockSwapRouter is ISwapRouter02 {
    TradeToken public immutable usdc;
    TradeToken public immutable weth;
    TradeFeed public immutable ethFeed;
    TradeFeed public immutable usdcFeed;
    uint256 public haircutBps;

    constructor(TradeToken usdc_, TradeToken weth_, TradeFeed ethFeed_, TradeFeed usdcFeed_) {
        usdc = usdc_;
        weth = weth_;
        ethFeed = ethFeed_;
        usdcFeed = usdcFeed_;
    }

    function setHaircut(uint256 bps) external {
        haircutBps = bps;
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external payable returns (uint256 amountOut) {
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        amountOut = _quote(p.tokenIn, p.amountIn);
        if (haircutBps > 0) amountOut = amountOut * (10_000 - haircutBps) / 10_000;
        IERC20(p.tokenOut).transfer(p.recipient, amountOut);
    }

    function _quote(address tokenIn, uint256 amountIn) internal view returns (uint256) {
        (, int256 eth,,,) = ethFeed.latestRoundData();
        (, int256 usd,,,) = usdcFeed.latestRoundData();
        if (tokenIn == address(usdc)) return amountIn * uint256(usd) * 1e12 / uint256(eth);
        return amountIn * uint256(eth) / uint256(usd) / 1e12;
    }
}

/// @notice Guards on the bounded strategy. No fork and no broadcast.
contract TradingStrategyTest is Test {
    uint256 internal constant BPS = 10_000;

    TradeToken internal usdc;
    TradeToken internal weth;
    TradeFeed internal ethFeed;
    TradeFeed internal usdcFeed;
    MockSwapRouter internal router;
    TwoKeyStub internal guard;
    VeriYieldBoundedTradingStrategy internal strategy;
    address internal trader = makeAddr("trader");
    address internal timelock = makeAddr("timelock");

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new TradeToken("USDC", 6);
        weth = new TradeToken("WETH", 18);
        ethFeed = new TradeFeed(3_000e8);
        usdcFeed = new TradeFeed(1e8);
        router = new MockSwapRouter(usdc, weth, ethFeed, usdcFeed);
        guard = new TwoKeyStub();
        strategy = _strategy(_loose());
        usdc.mint(address(router), 10_000_000e6);
        weth.mint(address(router), 10_000e18);
        _fund(100_000e6);
    }

    function test_constructorRefusesZeroWeth() public {
        VeriYieldBoundedTradingStrategy.Init memory init = VeriYieldBoundedTradingStrategy.Init({
            vault: address(this),
            usdc: address(usdc),
            weth: address(0),
            router: address(router),
            ethUsdFeed: address(ethFeed),
            usdcUsdFeed: address(usdcFeed),
            guardianModule: address(guard),
            timelock: timelock,
            trader: trader
        });
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadParams.selector);
        new VeriYieldBoundedTradingStrategy(init, _loose());
    }

    function test_replayAndUnknownTokenAndUnknownRouter() public {
        bytes32 id = keccak256("one");
        _buy(id, 1_000e6);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.IntentUsed.selector);
        strategy.executeTrade(id, address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TokenNotAllowed.selector);
        strategy.executeTrade(keccak256("bad"), makeAddr("dai"), address(weth), 1_000e6, 0, 500, block.timestamp);

        assertEq(strategy.router(), address(router));
        assertEq(usdc.allowance(address(strategy), address(router)), 0);
        assertEq(usdc.allowance(address(strategy), makeAddr("other-router")), 0);
        assertEq(weth.balanceOf(makeAddr("other-router")), 0);
    }

    function test_staleFeedBadRoundAndSlippage() public {
        ethFeed.setUpdatedAt(block.timestamp - 2 hours);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.StalePrice.selector);
        strategy.executeTrade(keccak256("stale"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);

        ethFeed.setUpdatedAt(block.timestamp);
        ethFeed.setRound(5, 4);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BadPrice.selector);
        strategy.executeTrade(keccak256("round"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);

        ethFeed.setRound(6, 6);
        router.setHaircut(200);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.Slippage.selector);
        strategy.executeTrade(keccak256("slip"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);
        assertEq(usdc.allowance(address(strategy), address(router)), 0);
    }

    function test_sizeTurnoverExposureAndCooldown() public {
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TradeTooLarge.selector);
        strategy.executeTrade(keccak256("big"), address(usdc), address(weth), 6_000e6, 0, 500, block.timestamp);

        _buy(keccak256("a"), 1_000e6);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.CooldownActive.selector);
        strategy.executeTrade(keccak256("b"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);

        VeriYieldBoundedTradingStrategy exposed = _strategy(
            VeriYieldBoundedTradingStrategy.Limits({
                maxTradeAbs: 5_000e6,
                turnoverAbs: 50_000e6,
                maxExposureBps: 2_000,
                cooldown: 0,
                maxSlippageBps: 50,
                maxDrawdownBps: 5_000,
                ethStaleAfter: 1 hours,
                usdcStaleAfter: 1 hours
            })
        );
        _fundTo(exposed, 10_000e6);
        vm.prank(trader);
        exposed.executeTrade(keccak256("e1"), address(usdc), address(weth), 1_500e6, 0, 500, block.timestamp);
        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.ExposureCap.selector);
        exposed.executeTrade(keccak256("e2"), address(usdc), address(weth), 1_500e6, 0, 500, block.timestamp);

        VeriYieldBoundedTradingStrategy tight = _strategy(
            VeriYieldBoundedTradingStrategy.Limits({
                maxTradeAbs: 2_000e6,
                turnoverAbs: 3_000e6,
                maxExposureBps: 8_000,
                cooldown: 0,
                maxSlippageBps: 50,
                maxDrawdownBps: 5_000,
                ethStaleAfter: 1 hours,
                usdcStaleAfter: 1 hours
            })
        );
        _fundTo(tight, 20_000e6);
        vm.startPrank(trader);
        tight.executeTrade(keccak256("t1"), address(usdc), address(weth), 2_000e6, 0, 500, block.timestamp);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TurnoverCap.selector);
        tight.executeTrade(keccak256("t2"), address(usdc), address(weth), 2_000e6, 0, 500, block.timestamp);
        vm.warp(block.timestamp + 1 days);
        _refreshFeeds();
        tight.executeTrade(keccak256("t3"), address(usdc), address(weth), 2_000e6, 0, 500, block.timestamp);
        vm.stopPrank();
    }

    function test_drawdownTripsAndResetAndGuardianFlatten() public {
        VeriYieldBoundedTradingStrategy book = _strategy(
            VeriYieldBoundedTradingStrategy.Limits({
                maxTradeAbs: 20_000e6,
                turnoverAbs: 100_000e6,
                maxExposureBps: 8_000,
                cooldown: 0,
                maxSlippageBps: 50,
                maxDrawdownBps: 1_000,
                ethStaleAfter: 1 hours,
                usdcStaleAfter: 1 hours
            })
        );
        _fundTo(book, 10_000e6);
        vm.prank(trader);
        book.executeTrade(keccak256("risk"), address(usdc), address(weth), 8_000e6, 0, 500, block.timestamp);

        ethFeed.setAnswer(2_400e8);
        assertTrue(book.syncBreaker());
        VeriYieldBoundedTradingStrategy.PositionState memory state = book.getPositionState();
        assertTrue(state.breakerTripped);
        assertGt(state.heldWeth, 0);
        assertGt(state.highWaterMark, 0);
        assertLt(state.oracleNav, 10_000e6);

        vm.prank(trader);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.BreakerOn.selector);
        book.executeTrade(keccak256("blocked"), address(usdc), address(weth), 100e6, 0, 500, block.timestamp);

        uint256 wethBefore = weth.balanceOf(address(book));
        vm.prank(address(guard));
        uint256 usdcOut = book.flattenToUSDC(keccak256("guardian"), address(weth), 0, 500, block.timestamp);
        assertGt(usdcOut, 0);
        assertEq(weth.balanceOf(address(book)), 0);
        assertLt(wethBefore, type(uint256).max);

        vm.prank(address(guard));
        book.emergencyWithdraw(1);
        vm.prank(timelock);
        book.resetBreaker();
        assertFalse(book.getPositionState().breakerTripped);

        vm.prank(trader);
        book.executeTrade(keccak256("again"), address(usdc), address(weth), 1_000e6, 0, 500, block.timestamp);
        vm.prank(address(guard));
        book.emergencyWithdraw(type(uint256).max);
        assertEq(weth.balanceOf(address(book)), 0);
    }

    function test_sharePriceFollowsOraclePnl() public {
        TestnetVault vault = new TestnetVault(address(usdc), address(this), address(uint160(uint256(keccak256("pnl")))));
        VeriYieldBoundedTradingStrategy book = new VeriYieldBoundedTradingStrategy(
            VeriYieldBoundedTradingStrategy.Init({
                vault: address(vault),
                usdc: address(usdc),
                weth: address(weth),
                router: address(router),
                ethUsdFeed: address(ethFeed),
                usdcUsdFeed: address(usdcFeed),
                guardianModule: address(guard),
                timelock: timelock,
                trader: trader
            }),
            _loose()
        );
        vault.add_strategy(address(book), true);
        vault.update_max_debt_for_strategy(address(book), 100_000e6);
        usdc.mint(address(this), 10_000e6);
        usdc.approve(address(vault), 10_000e6);
        vault.deposit(10_000e6, address(this));
        uint256 pps = vault.pricePerShare();
        vault.update_debt(address(book), 5_000e6, 0);

        vm.prank(trader);
        book.executeTrade(keccak256("pnl"), address(usdc), address(weth), 2_000e6, 0, 500, block.timestamp);
        ethFeed.setAnswer(3_300e8);
        (uint256 profit, uint256 loss) = vault.process_report(address(book));
        assertGt(profit, 0);
        assertEq(loss, 0);
        assertGt(vault.pricePerShare(), pps);

        ethFeed.setAnswer(2_000e8);
        uint256 rich = vault.pricePerShare();
        (profit, loss) = vault.process_report(address(book));
        assertEq(profit, 0);
        assertGt(loss, 0);
        assertLt(vault.pricePerShare(), rich);
    }

    function test_looseningLimitsNeedsTwoKey() public {
        VeriYieldBoundedTradingStrategy.Limits memory next = _loose();
        next.maxTradeAbs = 20_000e6;
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TwoKeyRequired.selector);
        strategy.setLimits(next);

        guard.set(true);
        vm.prank(timelock);
        strategy.setLimits(next);
        (uint256 maxTrade,,,,,,,) = strategy.limits();
        assertEq(maxTrade, 20_000e6);

        guard.set(false);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldBoundedTradingStrategy.TwoKeyRequired.selector);
        strategy.setTrader(makeAddr("new"), true);
        guard.set(true);
        vm.prank(timelock);
        strategy.setTrader(makeAddr("new"), true);
        assertTrue(strategy.isTrader(makeAddr("new")));
        CreSimThrowaway sim = new CreSimThrowaway(TestnetConstants.CRE_SIM_FORWARDER);
        vm.prank(timelock);
        vm.expectRevert(CreSimGuard.SimForwarder.selector);
        strategy.setTrader(address(sim), true);
        assertFalse(strategy.isTrader(address(sim)));

        address[] memory refused = new address[](5);
        refused[0] = address(new RevertingSimProbe());
        refused[1] = address(new ShortSimProbe());
        refused[2] = address(new LongSimProbe());
        refused[3] = address(new FallbackOnlySimProbe());
        refused[4] = address(new TrueSimProbe());
        for (uint256 i = 0; i < refused.length; ++i) {
            vm.prank(timelock);
            vm.expectRevert(CreSimGuard.SimForwarder.selector);
            strategy.setTrader(refused[i], true);
            assertFalse(strategy.isTrader(refused[i]));
        }
        address honest = address(new FalseSimProbe());
        vm.prank(timelock);
        strategy.setTrader(honest, true);
        assertTrue(strategy.isTrader(honest));
        address keeper = makeAddr("keeper-eoa");
        vm.prank(timelock);
        strategy.setTrader(keeper, true);
        assertTrue(strategy.isTrader(keeper));

        vm.prank(timelock);
        strategy.setTrader(makeAddr("new"), false);
        assertFalse(strategy.isTrader(makeAddr("new")));
    }

    function testFuzz_aTradeInsideTheCapsClearsTheApproval(uint96 raw) public {
        vm.warp(block.timestamp + 1 days);
        _refreshFeeds();
        _flattenIfHeld(keccak256(abi.encode("pre", raw)));
        uint256 amount = bound(raw, 1e6, 2_000e6);
        bytes32 id = keccak256(abi.encode("fuzz", amount, raw));
        vm.prank(trader);
        uint256 out = strategy.executeTrade(id, address(usdc), address(weth), amount, 0, 500, block.timestamp);
        assertGt(out, 0);
        assertEq(usdc.allowance(address(strategy), address(router)), 0);
        assertTrue(strategy.usedIntents(id));
        assertGt(strategy.getPositionState().oracleNav, 0);
        _flattenIfHeld(keccak256(abi.encode("out", id)));
    }

    function testFuzz_oversizedOrEarlyTradesRevert(uint128 raw, uint32 wait) public {
        vm.warp(block.timestamp + 1 days);
        _refreshFeeds();
        _flattenIfHeld(keccak256(abi.encode("pre-early", raw, wait)));
        _buy(keccak256(abi.encode("seed", raw, wait)), 1_000e6);
        uint256 amount = bound(raw, 1, 50_000e6);
        uint256 pauseFor = bound(wait, 0, 120);
        vm.warp(block.timestamp + pauseFor);
        vm.prank(trader);
        if (pauseFor < 60) {
            vm.expectRevert(VeriYieldBoundedTradingStrategy.CooldownActive.selector);
        } else if (amount > 5_000e6) {
            vm.expectRevert(VeriYieldBoundedTradingStrategy.TradeTooLarge.selector);
        }
        strategy.executeTrade(
            keccak256(abi.encode(amount, pauseFor)), address(usdc), address(weth), amount, 0, 500, block.timestamp
        );
    }

    function _refreshFeeds() internal {
        ethFeed.setUpdatedAt(block.timestamp);
        usdcFeed.setUpdatedAt(block.timestamp);
    }

    function _flattenIfHeld(bytes32 id) internal {
        if (weth.balanceOf(address(strategy)) == 0) return;
        vm.prank(trader);
        strategy.flattenToUSDC(id, address(weth), 0, 500, block.timestamp);
    }

    function _buy(bytes32 id, uint256 amount) internal {
        vm.prank(trader);
        strategy.executeTrade(id, address(usdc), address(weth), amount, 0, 500, block.timestamp);
    }

    function _fund(uint256 amount) internal {
        _fundTo(strategy, amount);
    }

    function _fundTo(VeriYieldBoundedTradingStrategy book, uint256 amount) internal {
        usdc.mint(address(this), amount);
        usdc.approve(address(book), amount);
        book.deposit(amount, address(this));
    }

    function _strategy(VeriYieldBoundedTradingStrategy.Limits memory limits)
        internal
        returns (VeriYieldBoundedTradingStrategy)
    {
        return new VeriYieldBoundedTradingStrategy(
            VeriYieldBoundedTradingStrategy.Init({
                vault: address(this),
                usdc: address(usdc),
                weth: address(weth),
                router: address(router),
                ethUsdFeed: address(ethFeed),
                usdcUsdFeed: address(usdcFeed),
                guardianModule: address(guard),
                timelock: timelock,
                trader: trader
            }),
            limits
        );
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

/// @notice Fuzzer actor. Reverts are caught. The flags are what the invariant reads.
contract TradingHandler is Test {
    VeriYieldBoundedTradingStrategy public strategy;
    MockSwapRouter public router;
    TradeToken public usdc;
    TradeToken public weth;
    bool public tradedWhileTripped;
    bool public replayed;
    uint256 public trades;

    constructor() {
        vm.warp(1_700_000_000);
        usdc = new TradeToken("USDC", 6);
        weth = new TradeToken("WETH", 18);
        TradeFeed ethFeed = new TradeFeed(3_000e8);
        TradeFeed usdFeed = new TradeFeed(1e8);
        router = new MockSwapRouter(usdc, weth, ethFeed, usdFeed);
        TwoKeyStub guard = new TwoKeyStub();
        strategy = new VeriYieldBoundedTradingStrategy(
            VeriYieldBoundedTradingStrategy.Init({
                vault: address(this),
                usdc: address(usdc),
                weth: address(weth),
                router: address(router),
                ethUsdFeed: address(ethFeed),
                usdcUsdFeed: address(usdFeed),
                guardianModule: address(guard),
                timelock: address(this),
                trader: address(this)
            }),
            VeriYieldBoundedTradingStrategy.Limits({
                maxTradeAbs: 5_000e6,
                turnoverAbs: 50_000e6,
                maxExposureBps: 4_000,
                cooldown: 0,
                maxSlippageBps: 100,
                maxDrawdownBps: 2_000,
                ethStaleAfter: 1 hours,
                usdcStaleAfter: 1 hours
            })
        );
        usdc.mint(address(router), 10_000_000e6);
        weth.mint(address(router), 10_000e18);
        usdc.mint(address(this), 100_000e6);
        usdc.approve(address(strategy), type(uint256).max);
        strategy.deposit(50_000e6, address(this));
    }

    function trade(uint96 raw, uint256 salt) external {
        uint256 amount = bound(raw, 1e6, 5_000e6);
        bytes32 id = keccak256(abi.encode(salt, trades, amount));
        bool tripped = strategy.getPositionState().breakerTripped;
        try strategy.executeTrade(id, address(usdc), address(weth), amount, 0, 500, block.timestamp) {
            if (tripped) tradedWhileTripped = true;
            trades++;
        } catch {}
        if (strategy.usedIntents(id)) {
            try strategy.executeTrade(id, address(usdc), address(weth), amount, 0, 500, block.timestamp) {
                replayed = true;
            } catch {}
        }
    }

    function flatten(uint256 salt) external {
        if (weth.balanceOf(address(strategy)) == 0) return;
        try strategy.flattenToUSDC(keccak256(abi.encode("flat", salt)), address(weth), 0, 500, block.timestamp) {}
            catch {}
    }

    function sync() external {
        strategy.syncBreaker();
    }
}

contract TradingInvariantTest is Test {
    TradingHandler internal handler;

    function setUp() public {
        handler = new TradingHandler();
        targetContract(address(handler));
    }

    function invariant_approvalStaysClearAndReplayDoesNotFill() public view {
        assertEq(handler.usdc().allowance(address(handler.strategy()), address(handler.router())), 0);
        assertEq(handler.weth().allowance(address(handler.strategy()), address(handler.router())), 0);
        assertFalse(handler.tradedWhileTripped());
        assertFalse(handler.replayed());
    }
}
