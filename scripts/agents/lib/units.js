/** USDC helpers. Amounts on the wire are 6-decimal integers; API strings are decimal. */

export const USDC_DECIMALS = 6;
export const USDC_UNIT = 1_000_000n;
export const BPS = 10_000n;
export const WAD = 10n ** 18n;

export function usdcFromDecimal(text) {
  if (text == null) return null;
  const s = String(text).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error('USDC amount is not a decimal string');
  const neg = s.startsWith('-');
  const [w, f = ''] = (neg ? s.slice(1) : s).split('.');
  const frac = (f + '000000').slice(0, 6);
  const v = BigInt(w) * USDC_UNIT + BigInt(frac);
  return neg ? -v : v;
}

export function usdcToDecimal(units) {
  if (units == null) return null;
  const v = typeof units === 'bigint' ? units : BigInt(units);
  const neg = v < 0n;
  const a = neg ? -v : v;
  return (neg ? '-' : '') + (a / USDC_UNIT).toString() + '.' + (a % USDC_UNIT).toString().padStart(6, '0');
}

export function pctFromBps(bps) {
  if (bps == null) return null;
  return (Number(bps) / 100).toFixed(2);
}

export function isoFromSeconds(sec) {
  if (sec == null) return null;
  return new Date(Number(sec) * 1000).toISOString();
}

export function isoFromMs(ms) {
  if (ms == null) return null;
  return new Date(Number(ms)).toISOString();
}
