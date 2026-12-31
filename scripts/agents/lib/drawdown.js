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

/** Debt deltas are not flows. process_report rewrites current_debt without moving tokens. */
export function flowsFromTransfers(transfers, { vault, strategy }) {
  const v = String(vault).toLowerCase();
  const s = String(strategy).toLowerCase();
  const flows = [];
  for (const t of transfers ?? []) {
    const from = String(t.from ?? '').toLowerCase();
    const to = String(t.to ?? '').toLowerCase();
    const amount = BigInt(t.amount ?? t.value ?? 0);
    if (amount === 0n) continue;
    if (from === v && to === s) flows.push({ direction: 'in', amount, blockNumber: t.blockNumber ?? null });
    else if (from === s && to === v) flows.push({ direction: 'out', amount, blockNumber: t.blockNumber ?? null });
  }
  return flows;
}

/**
 * Drawdown decision from strategy equity and token-transfer flows.
 * A read failure fails closed: no buy, and HALT stays evaluable later.
 */
/** Apply each flow at the equity read for that flow's block, so an earlier loss is not diluted. */
export function applyFlowsAtBlockEquity({ units, flows }) {
  let u = units == null ? null : BigInt(units);
  for (const f of flows ?? []) {
    if (f.equityBefore == null) throw new Error('flow equity unavailable');
    const next = applyFlowsToUnits({ equityBefore: f.equityBefore, units: u, flows: [f] });
    u = next.units;
  }
  return u;
}

export function evaluateSleeveMove({ equity, equityBefore, peakNav, units, flows, readError, maxDrawdownBps = 500 }) {
  if (readError) {
    return { action: 'HOLD', code: 'READ_FAILED', halt: false, buy: false, detail: String(readError), units, peakNav };
  }
  const adjusted = applyFlowsToUnits({ equityBefore: equityBefore ?? equity, units, flows });
  const nextUnits = adjusted.units ?? units;
  const nav = navPerUnit(equity, nextUnits);
  const peak = updatePeak(peakNav, nav);
  const stop = hardDrawdownStop({ peak, equity: nav, maxDrawdownBps });
  return {
    action: stop.tripped ? 'HALT' : 'CONTINUE',
    code: stop.tripped ? 'HARD_DRAWDOWN' : 'OK',
    halt: stop.tripped,
    buy: !stop.tripped,
    nav,
    units: nextUnits,
    peakNav: peak,
    drawdownBps: stop.drawdownBps,
  };
}

export function navPerUnit(equity, units) {
  const e = BigInt(equity);
  const u = BigInt(units ?? 0);
  if (u <= 0n) return e;
  return (e * 1_000_000_000_000n) / u;
}

export function hardDrawdownStop({ peak, equity, maxDrawdownBps = 500 }) {
  const p = BigInt(peak);
  const e = BigInt(equity);
  const dd = drawdownBps(p, e);
  // Compare the unrounded loss with the bps threshold so an exact 5.00% drop halts.
  // Integer bps truncates, which can show 499 for a loss that is still >= 5%.
  const tripped = p > 0n && e < p && (p - e) * BPS >= BigInt(maxDrawdownBps) * p;
  return {
    tripped,
    drawdownBps: tripped && dd < BigInt(maxDrawdownBps) ? BigInt(maxDrawdownBps) : dd,
    peak: p,
    equity: e,
    action: tripped ? 'HALT' : 'CONTINUE',
    haltBuys: tripped,
    flatten: tripped,
  };
}
