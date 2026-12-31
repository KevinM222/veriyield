/**
 * Quote vs Chainlink oracle gate. Trade only when the Uniswap quote is within
 * maxSlippageBps of the oracle-implied output (default 100 bps).
 */
import { BPS } from './units.js';

/** Same arithmetic as VeriYieldBoundedTradingStrategy._usdcForWeth / _wethForUsdc (8-decimal feeds). */
export function oracleOut({ tokenIn, tokenOut, amountIn, usdc, weth, ethUsd, usdcUsd }) {
  if (ethUsd.decimals !== 8 || usdcUsd.decimals !== 8) throw new Error('expected 8-decimal Chainlink feeds');
  const inn = String(tokenIn).toLowerCase();
  const out = String(tokenOut).toLowerCase();
  const usdcA = String(usdc).toLowerCase();
  const wethA = String(weth).toLowerCase();
  if (inn === usdcA && out === wethA) return (amountIn * usdcUsd.answer * 1_000_000_000_000n) / ethUsd.answer;
  if (inn === wethA && out === usdcA) return (amountIn * ethUsd.answer) / usdcUsd.answer / 1_000_000_000_000n;
  throw new Error('token pair is not USDC/WETH');
}

export function quoteWithinOracle(quoteOut, oracleImplied, maxSlippageBps = 100) {
  if (quoteOut == null || oracleImplied == null || oracleImplied <= 0n) {
    return { ok: false, code: 'QUOTE_UNAVAILABLE', detail: 'quote or oracle output is missing' };
  }
  const slip = BigInt(maxSlippageBps);
  const floor = (oracleImplied * (BPS - slip)) / BPS;
  const gapBps = oracleImplied === 0n ? BPS : ((oracleImplied > quoteOut ? oracleImplied - quoteOut : 0n) * BPS) / oracleImplied;
  if (quoteOut < floor) {
    return { ok: false, code: 'SLIPPAGE', detail: 'quote is more than ' + maxSlippageBps + ' bps below the oracle', floor, gapBps, quoteOut, oracleImplied };
  }
  return { ok: true, code: 'WITHIN_ORACLE', floor, gapBps, quoteOut, oracleImplied };
}

/**
 * Buy-side price check. Paying more than maxSlippageBps above the oracle price
 * is worse even when the WETH output is still inside the output floor.
 * quoteOut / oracleOut < BPS / (BPS + slip) means the USDC-per-WETH price is too high.
 */
export function buyPriceWithinOracle(quoteOut, oracleImplied, maxSlippageBps = 100) {
  const base = quoteWithinOracle(quoteOut, oracleImplied, maxSlippageBps);
  if (!base.ok) return base;
  const slip = BigInt(maxSlippageBps);
  if (quoteOut * (BPS + slip) < oracleImplied * BPS) {
    return {
      ok: false,
      code: 'SLIPPAGE',
      detail: 'buy price is more than ' + maxSlippageBps + ' bps worse than the oracle',
      floor: base.floor,
      gapBps: base.gapBps,
      quoteOut,
      oracleImplied,
    };
  }
  return base;
}

/** Gate both directions: the intended trade and the reverse quote, so a one-sided pool cannot pass. */
export function gateBothDirections({ buyQuote, sellQuote, buyOracle, sellOracle, maxSlippageBps = 100 }) {
  const buy = buyPriceWithinOracle(buyQuote, buyOracle, maxSlippageBps);
  const sell = quoteWithinOracle(sellQuote, sellOracle, maxSlippageBps);
  if (!buy.ok || !sell.ok) {
    return { ok: false, code: 'HOLD_SLIPPAGE', buy, sell, detail: 'quote is outside the oracle band; holding' };
  }
  return { ok: true, code: 'QUOTES_OK', buy, sell };
}
