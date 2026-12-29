/**
 * Agent 4 decision: 4h bar close, SMA (or another module), both-direction oracle gate,
 * contract limits from getPositionState(), hard drawdown stop.
 */
import { loadStrategy, lastClosedBarStart } from './smaTrend.js';
import { gateBothDirections, oracleOut } from './slippage.js';
import { hardDrawdownStop, markEquityUsdc, navPerUnit, updatePeak } from './drawdown.js';
import { BPS } from './units.js';

export function decideTrading(input) {
  const {
    now,
    barSeconds = 14_400,
    lastDecidedBar = null,
    closes = [],
    strategyModule = 'sma-trend',
    smaFast = 6,
    smaSlow = 18,
    position,
    limits,
    quotes,
    feeds,
    tokens,
    peakEquity,
    hardDrawdownBps = 500,
    maxSlippageBps = 100,
    sleeveUsdc,
    navUnits = null,
    halted = false,
  } = input;

  const bar = lastClosedBarStart(now, barSeconds);
  const equity = markEquityUsdc({
    usdcUnits: position.idleUsdc,
    wethWei: position.heldWeth,
    ethUsd: feeds.ethUsd,
    usdcUsd: feeds.usdcUsd,
  });
  const index = navUnits == null ? equity : navPerUnit(equity, navUnits);
  const peak = updatePeak(peakEquity, index);
  const stop = hardDrawdownStop({ peak, equity: index, maxDrawdownBps: hardDrawdownBps });
  if (halted || stop.tripped) {
    return {
      action: 'HALT',
      code: halted && !stop.tripped ? 'HALT_RETRY' : 'HARD_DRAWDOWN',
      equity,
      index,
      peak,
      stop,
      bar,
      detail: halted && !stop.tripped
        ? 'persistent HALT: retry flatten until the position is flat'
        : 'flow-adjusted equity fell ' + hardDrawdownBps + ' bps below peak',
    };
  }
  if (position.breakerTripped) {
    return { action: 'FLATTEN', code: 'BREAKER', equity, index, peak, bar, detail: 'strategy breaker is set' };
  }
  if (lastDecidedBar != null && Number(lastDecidedBar) >= bar) {
    return { action: 'HOLD', code: 'BAR_ALREADY_DECIDED', equity, index, peak, bar, detail: 'this 4h bar was already decided' };
  }

  const decide = loadStrategy(strategyModule);
  const signal = decide({ closes, fast: smaFast, slow: smaSlow, heldWeth: position.heldWeth });
  if (signal.action === 'HOLD') return { action: 'HOLD', code: signal.code, equity, index, peak, bar, signal, detail: signal.detail };

  const slip = Math.min(Number(maxSlippageBps), Number(limits.maxSlippageBps ?? maxSlippageBps));
  const gated = gateBothDirections({
    buyQuote: quotes.buyOut,
    sellQuote: quotes.sellOut,
    buyOracle: quotes.buyOracle,
    sellOracle: quotes.sellOracle,
    maxSlippageBps: slip,
  });
  if (!gated.ok) return { action: 'HOLD', code: 'HOLD_SLIPPAGE', equity, index, peak, bar, signal, gated, detail: gated.detail };

  if (signal.action === 'BUY') {
    if (position.nextTradeTime && BigInt(now) < BigInt(position.nextTradeTime)) {
      return { action: 'HOLD', code: 'COOLDOWN', equity, index, peak, bar, signal, detail: 'strategy cooldown' };
    }
    let amountIn = position.idleUsdc;
    if (sleeveUsdc != null && amountIn > BigInt(sleeveUsdc)) amountIn = BigInt(sleeveUsdc);
    if (limits.maxTradeAbs != null && amountIn > BigInt(limits.maxTradeAbs)) amountIn = BigInt(limits.maxTradeAbs);
    if (limits.remainingTurnover != null && amountIn > BigInt(position.remainingTurnover)) amountIn = BigInt(position.remainingTurnover);
    if (amountIn <= 0n) return { action: 'HOLD', code: 'NO_CASH', equity, index, peak, bar, signal, detail: 'no USDC to buy with' };
    const oracle = oracleOut({ tokenIn: tokens.usdc, tokenOut: tokens.weth, amountIn, usdc: tokens.usdc, weth: tokens.weth, ethUsd: feeds.ethUsd, usdcUsd: feeds.usdcUsd });
    const minOut = (oracle * (BPS - BigInt(slip))) / BPS;
    return {
      action: 'BUY',
      code: signal.code,
      equity, index, peak, bar, signal, gated,
      trade: { tokenIn: tokens.usdc, tokenOut: tokens.weth, amountIn, minAmountOut: minOut, poolFee: tokens.poolFee },
      detail: signal.detail,
    };
  }

  if (signal.action === 'SELL') {
    if (position.heldWeth === 0n) return { action: 'HOLD', code: 'NOTHING_TO_SELL', equity, index, peak, bar, signal };
    return {
      action: 'FLATTEN',
      code: signal.code,
      equity, index, peak, bar, signal, gated,
      flatten: { tokenIn: tokens.weth, minUsdcOut: gated.sell.floor, poolFee: tokens.poolFee },
      detail: signal.detail,
    };
  }

  return { action: 'HOLD', code: 'UNKNOWN_SIGNAL', equity, index, peak, bar, signal };
}
