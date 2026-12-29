/**
 * Hard drawdown stop for Agent 4. Default 5% (500 bps) below the running peak
 * of Chainlink-marked equity. On trip: halt buys, flatten to USDC, write the stop file, log HALT.
 */
import { BPS } from './units.js';

export function markEquityUsdc({ usdcUnits, wethWei, ethUsd, usdcUsd }) {
  const cash = BigInt(usdcUnits);
  const held = BigInt(wethWei ?? 0);
  if (held === 0n) return cash;
  if (!ethUsd || !usdcUsd) throw new Error('feeds required to mark WETH');
  const wethUsdc = (held * ethUsd.answer) / usdcUsd.answer / 1_000_000_000_000n;
  return cash + wethUsdc;
}

export function updatePeak(peak, equity) {
  const p = peak == null ? equity : BigInt(peak);
  const e = BigInt(equity);
  return e > p ? e : p;
}

export function drawdownBps(peak, equity) {
  const p = BigInt(peak);
  const e = BigInt(equity);
  if (p <= 0n) return 0n;
  if (e >= p) return 0n;
  return ((p - e) * BPS) / p;
}

export function hardDrawdownStop({ peak, equity, maxDrawdownBps = 500 }) {
  const dd = drawdownBps(peak, equity);
  const tripped = dd >= BigInt(maxDrawdownBps);
  return {
    tripped,
    drawdownBps: dd,
    peak: BigInt(peak),
    equity: BigInt(equity),
    action: tripped ? 'HALT' : 'CONTINUE',
    haltBuys: tripped,
    flatten: tripped,
  };
}
