/**
 * Trading-sleeve PnL. Equity is USDC + WETH marked at Chainlink ETH/USD and USDC/USD.
 * Net of capital flows (setTargetDebt funding) and gas in USDC terms.
 */
import { usdcToDecimal } from './units.js';

export function wethToUsdc(wethWei, ethUsdAnswer, usdcUsdAnswer) {
  return (BigInt(wethWei) * BigInt(ethUsdAnswer)) / BigInt(usdcUsdAnswer) / 1_000_000_000_000n;
}

export function equityUsdc({ usdcUnits, wethWei, ethUsdAnswer, usdcUsdAnswer }) {
  const cash = BigInt(usdcUnits);
  const held = BigInt(wethWei ?? 0);
  if (held === 0n) return cash;
  return cash + wethToUsdc(held, ethUsdAnswer, usdcUsdAnswer);
}

/** Gas wei * ETH/USD / USDC/USD, in USDC 6-decimal units. */
export function gasToUsdc(gasWei, ethUsdAnswer, usdcUsdAnswer) {
  return (BigInt(gasWei) * BigInt(ethUsdAnswer)) / BigInt(usdcUsdAnswer) / 1_000_000_000_000n;
}

export function netFlows(flows) {
  let inn = 0n;
  let out = 0n;
  for (const f of flows ?? []) {
    const v = BigInt(f.amount);
    if (f.direction === 'in') inn += v;
    else if (f.direction === 'out') out += v;
  }
  return { in: inn, out, net: inn - out };
}

export function maxDrawdownFromPeak(equitySeries) {
  let peak = 0n;
  let maxDd = 0n;
  for (const e of equitySeries ?? []) {
    const v = BigInt(e);
    if (v > peak) peak = v;
    if (peak > 0n) {
      const dd = ((peak - v) * 10_000n) / peak;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return { peak, maxDrawdownBps: maxDd };
}

/**
 * PnL in USDC units: ending equity - starting equity - net capital in + gas already reflected in equity?
 * Convention: pnl = equity_now - net_flows_in + net_flows_out - gasUsdc - equity_start_adjusted.
 * If startEquity is the equity just after the first funding, subsequent flows are subtracted.
 */
export function computePnl({
  equityNow,
  startEquity = 0n,
  flows = [],
  gasUsdc = 0n,
  dayStartEquity = null,
}) {
  const now = BigInt(equityNow);
  const start = BigInt(startEquity);
  const { net } = netFlows(flows);
  const gas = BigInt(gasUsdc);
  const sinceStart = now - start - net - gas;
  const dayBase = dayStartEquity == null ? start : BigInt(dayStartEquity);
  const daily = now - dayBase - gas;
  const denom = start + (net > 0n ? net : 0n);
  const pct = denom === 0n ? null : Number((sinceStart * 10_000n) / denom) / 100;
  const dailyDenom = dayBase === 0n ? null : dayBase;
  const dailyPct = dailyDenom == null || dailyDenom === 0n ? null : Number((daily * 10_000n) / dailyDenom) / 100;
  return {
    equityNow: now,
    startEquity: start,
    netFlows: net,
    gasUsdc: gas,
    sinceStart,
    daily,
    sinceStartPct: pct,
    dailyPct,
  };
}

export function formatPnlBlock(pnl, mark) {
  return {
    equityUsdc: usdcToDecimal(pnl.equityNow),
    dailyPnlUsdc: usdcToDecimal(pnl.daily),
    dailyPnlPct: pnl.dailyPct,
    sinceStartPnlUsdc: usdcToDecimal(pnl.sinceStart),
    sinceStartPnlPct: pnl.sinceStartPct,
    maxDrawdownBps: pnl.maxDrawdownBps ?? null,
    markPrice: mark?.price ?? null,
    feed: mark?.feed ?? null,
    roundUpdatedAt: mark?.updatedAtIso ?? null,
    roundAgeSeconds: mark?.ageSeconds ?? null,
  };
}
