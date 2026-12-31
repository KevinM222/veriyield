/**
 * Baseline SMA trend rule on 4h closes. Fast SMA above slow SMA => long WETH;
 * fast below slow => flat USDC. Pluggable: Agent 4 loads strategyModule from config.
 */

export function sma(values, period) {
  if (!Array.isArray(values) || values.length < period || period <= 0) return null;
  const slice = values.slice(-period);
  const sum = slice.reduce((a, b) => a + b, 0);
  return sum / period;
}

export function smaTrendDecision({ closes, fast = 6, slow = 18, heldWeth = 0n }) {
  if (!closes || closes.length < slow) {
    return { action: 'HOLD', code: 'INSUFFICIENT_BARS', detail: 'need ' + slow + ' closed 4h bars' };
  }
  const f = sma(closes, fast);
  const s = sma(closes, slow);
  if (f == null || s == null) return { action: 'HOLD', code: 'INSUFFICIENT_BARS', detail: 'SMA unavailable' };
  const long = f > s;
  const holding = BigInt(heldWeth) > 0n;
  if (long && !holding) return { action: 'BUY', code: 'SMA_LONG', fast: f, slow: s, detail: 'fast SMA above slow SMA: buy WETH' };
  if (!long && holding) return { action: 'SELL', code: 'SMA_FLAT', fast: f, slow: s, detail: 'fast SMA at or below slow SMA: sell WETH' };
  return { action: 'HOLD', code: long ? 'ALREADY_LONG' : 'ALREADY_FLAT', fast: f, slow: s, detail: 'position already matches the SMA trend' };
}

export function lastClosedBarStart(nowSeconds, barSeconds = 14_400) {
  const n = Number(nowSeconds);
  const b = Number(barSeconds);
  return Math.floor(n / b) * b - b;
}

export const STRATEGIES = {
  'sma-trend': smaTrendDecision,
};

export function loadStrategy(name) {
  const fn = STRATEGIES[name];
  if (!fn) throw new Error('unknown strategy module ' + name);
  return fn;
}
