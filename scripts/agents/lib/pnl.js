/**
 * Trading-sleeve PnL. Equity is USDC + WETH marked at Chainlink ETH/USD and USDC/USD.
 * PnL = equity_end - equity_start - net_inflows - gas.
 * Funding in is a positive net inflow; a withdrawal is negative.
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
 * Since-start PnL uses the equity at the start of the measurement window
 * (0 before the first funding) and subtracts net inflows during that window.
 * Daily PnL uses the equity at the start of the day, not the since-start baseline.
 */
export function computePnl({
  equityNow,
  startEquity = 0n,
  flows = [],
  gasUsdc = 0n,
  dayStartEquity = null,
  dayFlows = [],
  dayGasUsdc = null,
  dailyReason = null,
}) {
  const now = BigInt(equityNow);
  const start = BigInt(startEquity);
  const { net } = netFlows(flows);
  const gas = BigInt(gasUsdc);
  const sinceStart = now - start - net - gas;
  const dayBase = dayStartEquity == null ? null : BigInt(dayStartEquity);
  const dayNet = netFlows(dayFlows).net;
  const dayGas = dayGasUsdc == null ? 0n : BigInt(dayGasUsdc);
  const daily = dayBase == null ? null : now - dayBase - dayNet - dayGas;
  const denom = start + (net > 0n ? net : 0n);
  const pct = denom === 0n ? null : Number((sinceStart * 10_000n) / denom) / 100;
  const dailyPct = dayBase == null || dayBase === 0n || daily == null ? null : Number((daily * 10_000n) / dayBase) / 100;
  return {
    equityNow: now,
    startEquity: start,
    netFlows: net,
    gasUsdc: gas,
    sinceStart,
    daily,
    sinceStartPct: pct,
    dailyPct,
    dailyReason: daily == null ? (dailyReason ?? 'day-start equity unavailable') : null,
  };
}

export function formatPnlBlock(pnl, mark) {
  return {
    equityUsdc: usdcToDecimal(pnl.equityNow),
    dailyPnlUsdc: pnl.daily == null ? null : usdcToDecimal(pnl.daily),
    dailyPnlPct: pnl.dailyPct,
    sinceStartPnlUsdc: pnl.sinceStart == null ? null : usdcToDecimal(pnl.sinceStart),
    sinceStartPnlPct: pnl.sinceStart == null ? null : pnl.sinceStartPct,
    currentDrawdownBps: pnl.currentDrawdownBps ?? null,
    maxDrawdownBps: pnl.maxDrawdownBps ?? null,
    markPrice: mark?.price ?? null,
    feed: mark?.feed ?? null,
    roundUpdatedAt: mark?.updatedAtIso ?? null,
    roundAgeSeconds: mark?.ageSeconds ?? null,
    dailyPnlReason: pnl.daily == null ? (pnl.dailyReason ?? 'day-start equity unavailable') : null,
    sinceStartReason: pnl.sinceStart == null ? (pnl.sinceStartReason ?? 'SINCE_START_UNAVAILABLE') : null,
  };
}

/** UTC midnight of the day containing `nowSec`. */
export function utcDayStart(nowSec) {
  const d = new Date(Number(nowSec) * 1000);
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000);
}
