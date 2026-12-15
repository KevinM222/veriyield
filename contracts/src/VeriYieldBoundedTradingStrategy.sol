// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IAggregatorV3} from "./interfaces/IChainlink.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {CreSimGuard} from "./libraries/CreSimGuard.sol";

/// @title VeriYieldBoundedTradingStrategy
/// @notice Vault strategy that holds USDC and at most one risk asset, WETH.
/// Swaps go through one Uniswap v3 SwapRouter02. A trade has to clear an
/// allowlist, an exact approval that is cleared afterward, a Chainlink
/// slippage bound, a size cap, a 24h turnover cap, an exposure cap, a cooldown,
/// and a high-water-mark drawdown breaker. The TRADER role and every limit are
/// changed by the TL72 timelock. Loosening a limit needs the guardian two-key
/// switch, the same rule as {AllocatorGuard.setParams}.
///
/// {estimatedAssets} prices WETH with the same feeds, so a vault report moves
/// the share price with unrealized PnL. {withdraw} pays idle USDC only. WETH
/// comes back to USDC through {flattenToUSDC} or {emergencyWithdraw}.
contract VeriYieldBoundedTradingStrategy is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Init {
        address vault;
        address usdc;
        address weth;
        address router;
        address ethUsdFeed;
        address usdcUsdFeed;
        address guardianModule;
        address timelock;
        address trader;
    }

    struct Limits {
        uint256 maxTradeAbs;
        uint256 turnoverAbs;
        uint256 maxExposureBps;
        uint256 cooldown;
        uint256 maxSlippageBps;
        uint256 maxDrawdownBps;
        uint256 ethStaleAfter;
        uint256 usdcStaleAfter;
    }

    /// @dev Idle USDC, WETH held, oracle NAV in USDC, 24h turnover still
    /// available, the next time a trade is allowed (0 if none has run), the
    /// high-water mark of NAV per unit of cost basis (1e18 = 1), and the breaker.
    struct PositionState {
        uint256 idleUsdc;
        uint256 heldWeth;
        uint256 oracleNav;
        uint256 remainingTurnover;
        uint256 nextTradeTime;
        uint256 highWaterMark;
        bool breakerTripped;
    }

    uint256 internal constant BPS = 10_000;
    uint256 internal constant PPS = 1e18;
    uint256 internal constant DAY = 1 days;

    address public immutable vault;
    IERC20 public immutable usdc;
    IERC20 public immutable weth;
    address public immutable router;
    IAggregatorV3 public immutable ethUsdFeed;
    IAggregatorV3 public immutable usdcUsdFeed;
    /// @dev Guardian module. Flatten, emergency unwind, breaker reset, and shutdown.
    address public immutable emergencyAdmin;
    address public immutable TIMELOCK;

    Limits public limits;
    mapping(address => bool) public isTrader;
    mapping(bytes32 => bool) public usedIntents;
    mapping(uint24 => bool) public allowedFee;

    bool public shutdown;
    bool public breakerTripped;
    /// @dev Net USDC basis, scaled on deposits and withdrawals so those do not
    /// look like PnL. The high-water mark is on NAV / basis, not raw NAV.
    uint256 public costBasis;
    uint256 public hwmPps;
    uint256 public lastTrade;
    uint256 public windowStart;
    uint256 public turnoverUsed;
    /// @dev Last fresh oracle value of the WETH balance. Used when a feed is stale
    /// so a report still has a number. Trades themselves revert on a stale feed.
    uint256 public lastWethValue;

    event TradeExecuted(
        bytes32 indexed intentId,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        uint256 oracleOut
    );
    event PositionFlattened(bytes32 indexed intentId, address indexed tokenIn, uint256 amountIn, uint256 usdcOut);
    event DrawdownTripped(uint256 nav, uint256 highWaterMark);
    event BreakerReset(address indexed by, uint256 highWaterMark);
    event TraderUpdated(address indexed who, bool ok);
    event LimitsUpdated(
        uint256 maxTradeAbs,
        uint256 turnoverAbs,
        uint256 maxExposureBps,
        uint256 cooldown,
        uint256 maxSlippageBps,
        uint256 maxDrawdownBps
    );
    event FeeUpdated(uint24 fee, bool ok);

    error NotTrader();
    error NotTimelock();
    error NotEmergencyAdmin();
    error OnlyVault();
    error IntentUsed();
    error TokenNotAllowed();
    error FeeNotAllowed();
    error Expired();
    error BadAmount();
    error StalePrice();
    error BadPrice();
    error Slippage();
    error TradeTooLarge();
    error TurnoverCap();
    error ExposureCap();
    error CooldownActive();
    error BreakerOn();
    error StrategyShutdown();
    error TwoKeyRequired();
    error BadParams();

    constructor(Init memory init, Limits memory initial) {
        if (
            init.vault == address(0) || init.usdc == address(0) || init.weth == address(0) || init.router == address(0)
                || init.ethUsdFeed == address(0) || init.usdcUsdFeed == address(0) || init.guardianModule == address(0)
                || init.timelock == address(0)
        ) revert BadParams();
        if (init.usdc == init.weth || init.router == init.usdc || init.router == init.weth) revert BadParams();
        if (IERC20Metadata(init.usdc).decimals() != 6 || IERC20Metadata(init.weth).decimals() != 18) revert BadParams();
        if (IAggregatorV3(init.ethUsdFeed).decimals() != 8 || IAggregatorV3(init.usdcUsdFeed).decimals() != 8) {
            revert BadParams();
        }
        _checkLimits(initial);

        vault = init.vault;
        usdc = IERC20(init.usdc);
        weth = IERC20(init.weth);
        router = init.router;
        ethUsdFeed = IAggregatorV3(init.ethUsdFeed);
        usdcUsdFeed = IAggregatorV3(init.usdcUsdFeed);
        emergencyAdmin = init.guardianModule;
        TIMELOCK = init.timelock;
        limits = initial;
        allowedFee[500] = true;
        if (init.trader != address(0)) isTrader[init.trader] = true;
        windowStart = block.timestamp;
        emit FeeUpdated(500, true);
        if (init.trader != address(0)) emit TraderUpdated(init.trader, true);
        emit LimitsUpdated(
            initial.maxTradeAbs,
            initial.turnoverAbs,
            initial.maxExposureBps,
            initial.cooldown,
            initial.maxSlippageBps,
            initial.maxDrawdownBps
        );
    }

    function asset() external view returns (address) {
        return address(usdc);
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    function tendTrigger() external pure returns (bool, bytes memory) {
        return (false, "");
    }

    /// @notice No tend work. Reporter treats a false trigger as a no-op.
    function tend() external pure {}

    function getPositionState() external view returns (PositionState memory) {
        (uint256 nav,) = _nav();
        return PositionState({
            idleUsdc: usdc.balanceOf(address(this)),
            heldWeth: weth.balanceOf(address(this)),
            oracleNav: nav,
            remainingTurnover: _remaining(),
            nextTradeTime: lastTrade == 0 ? 0 : lastTrade + limits.cooldown,
            highWaterMark: hwmPps,
            breakerTripped: breakerTripped
        });
    }

    /// @notice Oracle NAV in USDC units. A stale feed uses the last fresh WETH value.
    function estimatedAssets() public view returns (uint256) {
        (uint256 nav,) = _nav();
        return nav;
    }

    function totalAssets() external view returns (uint256) {
        return estimatedAssets();
    }

    /// @notice Profit and loss versus the vault's booked debt. Balances stay put.
    function report() external view returns (uint256 profit, uint256 loss) {
        uint256 live = estimatedAssets();
        uint256 booked = _booked();
        if (live >= booked) profit = live - booked;
        else loss = booked - live;
    }

    function deposit(uint256 assets, address receiver) external nonReentrant returns (uint256) {
        if (shutdown) revert StrategyShutdown();
        if (msg.sender != vault || receiver != vault) revert OnlyVault();
        if (assets == 0) revert BadAmount();
        usdc.safeTransferFrom(msg.sender, address(this), assets);
        _scaleIn(assets);
        _syncBreaker();
        return assets;
    }

    /// @notice Pays idle USDC. WETH is not sold here. The vault's loss check
    /// applies when this returns less than requested.
    function withdraw(uint256 assets, address receiver, address) external nonReentrant returns (uint256) {
        if (msg.sender != vault) revert OnlyVault();
        uint256 loose = usdc.balanceOf(address(this));
        uint256 pay = assets > loose ? loose : assets;
        if (pay == 0) return 0;
        _scaleOut(pay);
        usdc.safeTransfer(receiver, pay);
        _syncBreaker();
        return pay;
    }

    function executeTrade(
        bytes32 intentId,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minAmountOut,
        uint24 poolFee,
        uint256 deadline
    ) external nonReentrant returns (uint256 amountOut) {
        if (!isTrader[msg.sender]) revert NotTrader();
        if (shutdown) revert StrategyShutdown();
        if (breakerTripped || _underwater()) revert BreakerOn();
        if (usedIntents[intentId]) revert IntentUsed();
        if (block.timestamp > deadline) revert Expired();
        if (amountIn == 0) revert BadAmount();
        if (!_pair(tokenIn, tokenOut)) revert TokenNotAllowed();
        if (!allowedFee[poolFee]) revert FeeNotAllowed();
        if (lastTrade != 0 && block.timestamp < lastTrade + limits.cooldown) revert CooldownActive();

        uint256 notional = _notional(tokenIn, amountIn);
        if (notional > limits.maxTradeAbs) revert TradeTooLarge();
        _chargeTurnover(notional);
        if (tokenOut == address(weth)) _exposureAfterBuy(amountIn);

        uint256 oracleOut = _oracleOut(tokenIn, tokenOut, amountIn);
        uint256 floor = _slipFloor(oracleOut);
        if (minAmountOut > floor) floor = minAmountOut;

        usedIntents[intentId] = true;
        lastTrade = block.timestamp;
        amountOut = _swap(tokenIn, tokenOut, amountIn, floor, poolFee);
        if (amountOut < floor) revert Slippage();
        _exposureNow();
        _markWeth();
        _syncBreaker();
        emit TradeExecuted(intentId, tokenIn, tokenOut, amountIn, amountOut, oracleOut);
    }

    /// @notice Sell the whole `tokenIn` balance back to USDC. TRADER or the guardian module.
    /// The drawdown breaker does not block this. The turnover cap does not either.
    function flattenToUSDC(bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline)
        external
        nonReentrant
        returns (uint256 usdcOut)
    {
        if (msg.sender != emergencyAdmin && !isTrader[msg.sender]) revert NotTrader();
        if (usedIntents[intentId]) revert IntentUsed();
        if (block.timestamp > deadline) revert Expired();
        if (tokenIn != address(weth)) revert TokenNotAllowed();
        if (!allowedFee[poolFee]) revert FeeNotAllowed();
        uint256 amountIn = weth.balanceOf(address(this));
        if (amountIn == 0) revert BadAmount();

        uint256 oracleOut = _oracleOut(tokenIn, address(usdc), amountIn);
        uint256 floor = _slipFloor(oracleOut);
        if (minUsdcOut > floor) floor = minUsdcOut;

        usedIntents[intentId] = true;
        usdcOut = _swap(tokenIn, address(usdc), amountIn, floor, poolFee);
        if (usdcOut < floor) revert Slippage();
        _markWeth();
        _syncBreaker();
        emit PositionFlattened(intentId, tokenIn, amountIn, usdcOut);
    }

    function shutdownStrategy() external {
        if (msg.sender != emergencyAdmin) revert NotEmergencyAdmin();
        shutdown = true;
    }

    /// @notice Sell WETH for USDC. `amount` is WETH wei, capped at the balance.
    /// Zero does nothing, matching the Aave lender. The guardian module is the only caller.
    function emergencyWithdraw(uint256 amount) external nonReentrant {
        if (msg.sender != emergencyAdmin) revert NotEmergencyAdmin();
        uint256 bal = weth.balanceOf(address(this));
        if (amount > bal) amount = bal;
        if (amount == 0) return;
        uint256 oracleOut = _oracleOut(address(weth), address(usdc), amount);
        uint256 floor = _slipFloor(oracleOut);
        _swap(address(weth), address(usdc), amount, floor, 500);
        _markWeth();
        _syncBreaker();
    }

    /// @notice Clear the breaker and set the high-water mark to the current pps.
    /// The timelock or the guardian module. This is not a loosening of the limit.
    function resetBreaker() external {
        if (msg.sender != TIMELOCK && msg.sender != emergencyAdmin) revert NotTimelock();
        breakerTripped = false;
        (uint256 nav,) = _nav();
        hwmPps = costBasis == 0 ? PPS : nav * PPS / costBasis;
        emit BreakerReset(msg.sender, hwmPps);
    }

    /// @notice Price the position and trip the breaker when the drawdown is past the cap.
    /// Anyone can call it. It cannot clear the breaker.
    function syncBreaker() external returns (bool tripped) {
        return _syncBreaker();
    }

    function setTrader(address who, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        if (who == address(0)) revert BadParams();
        if (ok) CreSimGuard.rejectSimReceiver(who);
        if (ok && !isTrader[who]) _requireTwoKey(keccak256(abi.encode("trader", who, ok)));
        isTrader[who] = ok;
        emit TraderUpdated(who, ok);
    }

    /// @notice Enable or disable a Uniswap fee tier. 100, 500, 3000, and 10000 only.
    /// Turning a tier on is a loosening.
    function setFeeAllowed(uint24 fee, bool ok) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        if (fee != 100 && fee != 500 && fee != 3000 && fee != 10000) revert FeeNotAllowed();
        if (!ok && fee == 500) revert BadParams();
        if (ok && !allowedFee[fee]) _requireTwoKey(keccak256(abi.encode("fee", fee, ok)));
        allowedFee[fee] = ok;
        emit FeeUpdated(fee, ok);
    }

    function setLimits(Limits calldata next) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        _checkLimits(next);
        Limits memory old = limits;
        bool loosening = next.maxTradeAbs > old.maxTradeAbs || next.turnoverAbs > old.turnoverAbs
            || next.maxExposureBps > old.maxExposureBps || next.cooldown < old.cooldown
            || next.maxSlippageBps > old.maxSlippageBps || next.maxDrawdownBps > old.maxDrawdownBps
            || next.ethStaleAfter > old.ethStaleAfter || next.usdcStaleAfter > old.usdcStaleAfter;
        if (loosening) {
            _requireTwoKey(
                keccak256(
                    abi.encode(
                        next.maxTradeAbs,
                        next.turnoverAbs,
                        next.maxExposureBps,
                        next.cooldown,
                        next.maxSlippageBps,
                        next.maxDrawdownBps,
                        next.ethStaleAfter,
                        next.usdcStaleAfter
                    )
                )
            );
        }
        limits = next;
        emit LimitsUpdated(
            next.maxTradeAbs, next.turnoverAbs, next.maxExposureBps, next.cooldown, next.maxSlippageBps, next.maxDrawdownBps
        );
    }

    function _swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, uint24 poolFee)
        internal
        returns (uint256 gained)
    {
        uint256 beforeIn = IERC20(tokenIn).balanceOf(address(this));
        uint256 beforeOut = IERC20(tokenOut).balanceOf(address(this));
        IERC20(tokenIn).forceApprove(router, amountIn);
        ISwapRouter02(router)
            .exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: tokenIn,
                    tokenOut: tokenOut,
                    fee: poolFee,
                    recipient: address(this),
                    amountIn: amountIn,
                    amountOutMinimum: minOut,
                    sqrtPriceLimitX96: 0
                })
            );
        IERC20(tokenIn).forceApprove(router, 0);
        uint256 spent = beforeIn - IERC20(tokenIn).balanceOf(address(this));
        if (spent != amountIn) revert Slippage();
        gained = IERC20(tokenOut).balanceOf(address(this)) - beforeOut;
        if (gained < minOut) revert Slippage();
        if (IERC20(tokenIn).allowance(address(this), router) != 0) revert Slippage();
    }

    /// @dev View form of the drawdown check. A reverting trade cannot store the flag,
    /// so {syncBreaker} is what makes {getPositionState} show the breaker.
    function _underwater() internal view returns (bool) {
        if (breakerTripped) return true;
        (uint256 nav, bool fresh) = _nav();
        if (!fresh || costBasis == 0 || hwmPps == 0) return false;
        uint256 pps = nav * PPS / costBasis;
        return pps * BPS < hwmPps * (BPS - limits.maxDrawdownBps);
    }

    function _syncBreaker() internal returns (bool tripped) {
        (uint256 nav, bool fresh) = _nav();
        if (!fresh || costBasis == 0) return breakerTripped;
        uint256 pps = nav * PPS / costBasis;
        if (hwmPps == 0 || pps > hwmPps) hwmPps = pps;
        uint256 band = BPS - limits.maxDrawdownBps;
        if (hwmPps > 0 && pps * BPS < hwmPps * band) {
            if (!breakerTripped) {
                breakerTripped = true;
                emit DrawdownTripped(nav, hwmPps);
            }
        }
        return breakerTripped;
    }

    function _scaleIn(uint256 assets) internal {
        (uint256 navAfter,) = _nav();
        uint256 before = navAfter > assets ? navAfter - assets : 0;
        if (before == 0 || costBasis == 0) costBasis += assets;
        else costBasis = costBasis * navAfter / before;
    }

    function _scaleOut(uint256 assets) internal {
        (uint256 navBefore,) = _nav();
        if (navBefore <= assets || costBasis == 0) costBasis = 0;
        else costBasis = costBasis * (navBefore - assets) / navBefore;
    }

    function _chargeTurnover(uint256 notional) internal {
        if (block.timestamp >= windowStart + DAY) {
            windowStart = block.timestamp;
            turnoverUsed = 0;
        }
        if (turnoverUsed + notional > limits.turnoverAbs) revert TurnoverCap();
        turnoverUsed += notional;
    }

    function _remaining() internal view returns (uint256) {
        if (block.timestamp >= windowStart + DAY) return limits.turnoverAbs;
        if (turnoverUsed >= limits.turnoverAbs) return 0;
        return limits.turnoverAbs - turnoverUsed;
    }

    /// @dev A buy that would leave WETH above the cap reverts before the swap.
    /// The check uses the oracle, so a fill at the floor cannot sneak past it.
    function _exposureAfterBuy(uint256 usdcIn) internal view {
        (uint256 nav,) = _nav();
        if (usdcIn > nav) revert ExposureCap();
        uint256 wethAfter = weth.balanceOf(address(this)) + _wethForUsdc(usdcIn);
        uint256 wethUsdc = _usdcForWeth(wethAfter);
        uint256 navAfter = nav - usdcIn + wethUsdc;
        if (navAfter == 0 || wethUsdc * BPS > navAfter * limits.maxExposureBps) revert ExposureCap();
    }

    function _exposureNow() internal view {
        (uint256 nav,) = _nav();
        if (nav == 0) return;
        uint256 wethUsdc = _usdcForWeth(weth.balanceOf(address(this)));
        if (wethUsdc * BPS > nav * limits.maxExposureBps) revert ExposureCap();
    }

    function _notional(address tokenIn, uint256 amountIn) internal view returns (uint256) {
        if (tokenIn == address(usdc)) return amountIn;
        return _usdcForWeth(amountIn);
    }

    function _oracleOut(address tokenIn, address tokenOut, uint256 amountIn) internal view returns (uint256) {
        if (tokenIn == address(usdc) && tokenOut == address(weth)) return _wethForUsdc(amountIn);
        if (tokenIn == address(weth) && tokenOut == address(usdc)) return _usdcForWeth(amountIn);
        revert TokenNotAllowed();
    }

    function _slipFloor(uint256 oracleOut) internal view returns (uint256) {
        return oracleOut * (BPS - limits.maxSlippageBps) / BPS;
    }

    function _pair(address tokenIn, address tokenOut) internal view returns (bool) {
        return (tokenIn == address(usdc) && tokenOut == address(weth))
            || (tokenIn == address(weth) && tokenOut == address(usdc));
    }

    function _nav() internal view returns (uint256 nav, bool fresh) {
        uint256 cash = usdc.balanceOf(address(this));
        uint256 held = weth.balanceOf(address(this));
        if (held == 0) return (cash, true);
        try this.quoteWeth(held) returns (uint256 value) {
            return (cash + value, true);
        } catch {
            return (cash + lastWethValue, false);
        }
    }

    /// @dev External so {_nav} can catch a stale read. Not a mutator.
    function quoteWeth(uint256 amount) external view returns (uint256) {
        if (msg.sender != address(this)) revert OnlyVault();
        return _usdcForWeth(amount);
    }

    function _markWeth() internal {
        uint256 held = weth.balanceOf(address(this));
        if (held == 0) {
            lastWethValue = 0;
            return;
        }
        try this.quoteWeth(held) returns (uint256 value) {
            lastWethValue = value;
        } catch {}
    }

    function _usdcForWeth(uint256 amount) internal view returns (uint256) {
        uint256 ethUsd = _price(ethUsdFeed, limits.ethStaleAfter);
        uint256 usdcUsd = _price(usdcUsdFeed, limits.usdcStaleAfter);
        return amount * ethUsd / usdcUsd / 1e12;
    }

    function _wethForUsdc(uint256 amount) internal view returns (uint256) {
        uint256 ethUsd = _price(ethUsdFeed, limits.ethStaleAfter);
        uint256 usdcUsd = _price(usdcUsdFeed, limits.usdcStaleAfter);
        return amount * usdcUsd * 1e12 / ethUsd;
    }

    function _price(IAggregatorV3 feed, uint256 staleAfter) internal view returns (uint256) {
        (uint80 roundId, int256 answer, , uint256 updatedAt, uint80 answeredInRound) = feed.latestRoundData();
        if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) revert BadPrice();
        if (answeredInRound < roundId) revert BadPrice();
        if (block.timestamp - updatedAt > staleAfter) revert StalePrice();
        return uint256(answer);
    }

    function _booked() internal view returns (uint256) {
        (bool ok, bytes memory data) = vault.staticcall(abi.encodeWithSignature("strategies(address)", address(this)));
        if (!ok || data.length < 96) return 0;
        (, , uint256 currentDebt,) = abi.decode(data, (uint256, uint256, uint256, uint256));
        return currentDebt;
    }

    function _checkLimits(Limits memory next) internal pure {
        if (next.maxExposureBps > BPS || next.maxSlippageBps >= BPS || next.maxDrawdownBps >= BPS) revert BadParams();
        if (next.ethStaleAfter == 0 || next.usdcStaleAfter == 0) revert BadParams();
    }

    function _requireTwoKey(bytes32 op) internal view {
        (bool ok, bytes memory data) =
            emergencyAdmin.staticcall(abi.encodeWithSignature("twoKeyShutdown()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
        (ok, data) = emergencyAdmin.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return;
        (ok, data) = emergencyAdmin.staticcall(abi.encodeWithSignature("operationConfirmed(bytes32)", op));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert TwoKeyRequired();
    }
}
