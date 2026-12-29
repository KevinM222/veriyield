/**
 * Hard drawdown stop for Agent 4. Default 5% (500 bps) below the running peak
 * of flow-adjusted equity (NAV per unit). A deposit raises units; a withdrawal
 * lowers them, so capital moves do not look like trading PnL.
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

/**
 * NAV-per-unit index. `units` is the share count. A flow changes units at the
 * pre-flow NAV so the index itself only moves with trading PnL.
 */
export function applyFlowsToUnits({ equityBefore, units, flows }) {
  let u = units == null ? null : BigInt(units);
  let eq = BigInt(equityBefore ?? 0);
  for (const f of flows ?? []) {
    const amt = BigInt(f.amount);
    if (amt === 0n) continue;
    if (u == null || u === 0n || eq <= 0n) {
      u = (u ?? 0n) + (f.direction === 'out' ? -amt : amt);
      eq = f.direction === 'out' ? eq - amt : eq + amt;
      continue;
    }
    const nav = (eq * 1_000_000_000_000n) / u;
    if (nav <= 0n) continue;
    const deltaUnits = (amt * 1_000_000_000_000n) / nav;
    if (f.direction === 'in') {
      u += deltaUnits;
      eq += amt;
    } else {
      u = u > deltaUnits ? u - deltaUnits : 0n;
      eq = eq > amt ? eq - amt : 0n;
    }
  }
  return { units: u, equityAfterFlows: eq };
}

/** Sleeve flows from allocation debt deltas. Trading does not change vault debt. */
export function flowsFromDebtDelta(previousDebt, currentDebt) {
  if (previousDebt == null || currentDebt == null) return [];
  const prev = BigInt(previousDebt);
  const cur = BigInt(currentDebt);
  if (cur > prev) return [{ direction: 'in', amount: cur - prev }];
  if (prev > cur) return [{ direction: 'out', amount: prev - cur }];
  return [];
}

export function navPerUnit(equity, units) {
  const e = BigInt(equity);
  const u = BigInt(units ?? 0);
  if (u <= 0n) return e;
  return (e * 1_000_000_000_000n) / u;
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
