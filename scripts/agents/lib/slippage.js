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

/**
 * Two-sided band, same as StandinQuoteFork: reject when the quote is more than
 * maxSlippageBps away from the oracle in either direction.
 * A quote far above the oracle means the pool is off-peg.
 */
export function quoteWithinOracle(quoteOut, oracleImplied, maxSlippageBps = 100) {
  if (quoteOut == null || oracleImplied == null || oracleImplied <= 0n) {
    return { ok: false, code: 'QUOTE_UNAVAILABLE', detail: 'quote or oracle output is missing' };
  }
  const slip = BigInt(maxSlippageBps);
  const floor = (oracleImplied * (BPS - slip)) / BPS;
  const ceiling = (oracleImplied * (BPS + slip)) / BPS;
  const delta = quoteOut > oracleImplied ? quoteOut - oracleImplied : oracleImplied - quoteOut;
  const gapBps = (delta * BPS) / oracleImplied;
  if (quoteOut < floor) {
    return { ok: false, code: 'SLIPPAGE', detail: 'quote is more than ' + maxSlippageBps + ' bps below the oracle', floor, ceiling, gapBps, quoteOut, oracleImplied };
  }
  if (quoteOut > ceiling) {
    return { ok: false, code: 'OFF_PEG', detail: 'quote is more than ' + maxSlippageBps + ' bps above the oracle', floor, ceiling, gapBps, quoteOut, oracleImplied };
  }
  return { ok: true, code: 'WITHIN_ORACLE', floor, ceiling, gapBps, quoteOut, oracleImplied };
}

/** Gate both directions: the intended trade and the reverse quote, so a one-sided pool cannot pass. */
export function gateBothDirections({ buyQuote, sellQuote, buyOracle, sellOracle, maxSlippageBps = 100 }) {
  const buy = quoteWithinOracle(buyQuote, buyOracle, maxSlippageBps);
  const sell = quoteWithinOracle(sellQuote, sellOracle, maxSlippageBps);
  if (!buy.ok || !sell.ok) {
    const offPeg = buy.code === 'OFF_PEG' || sell.code === 'OFF_PEG';
    return {
      ok: false,
      code: offPeg ? 'HOLD_OFF_PEG' : 'HOLD_SLIPPAGE',
      buy,
      sell,
      detail: offPeg ? 'quote is more than the oracle band above the oracle; holding' : 'quote is outside the oracle band; holding',
    };
  }
  return { ok: true, code: 'QUOTES_OK', buy, sell };
}
