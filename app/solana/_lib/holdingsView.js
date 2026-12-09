import { formatAmount, shortenAddress } from './format';
import { knownTokenMap } from './tokenMeta';
import { formatMicroUsd, valueMicroUsd } from './valuation';

// valueMicroUsd scales a price to 8 decimal places, so one dollar is 1e8.
export const ONE_USD_MICRO = 100_000_000n;

export function knownProgram(mint, tokens) {
  const program = knownTokenMap(tokens).get(mint)?.program;
  if (program === 'spl-token') return 'SPL Token';
  if (program === 'token-2022') return 'Token-2022';
  return '';
}

export function holdingUsdMicro(row, prices) {
  if (!row?.verified) return null;
  if (typeof row.raw !== 'bigint' || !Number.isInteger(row.decimals)) return null;
  const price = prices?.[row.mint];
  if (price == null || price === '') return null;
  return valueMicroUsd(row.raw, row.decimals, price);
}

export function isDustHolding(row) {
  if (typeof row?.raw !== 'bigint' || !Number.isInteger(row.decimals)) return false;
  return formatAmount(row.raw, row.decimals) === '<0.0001';
}

export function isSmallHolding(row) {
  if (typeof row?.usdMicro === 'bigint') return row.usdMicro < ONE_USD_MICRO;
  return isDustHolding(row);
}

export function decorateHoldings(rows, prices) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map((row) => {
    const usdMicro = holdingUsdMicro(row, prices);
    return {
      mint: typeof row?.mint === 'string' ? row.mint : '',
      symbol: typeof row?.symbol === 'string' ? row.symbol : '',
      name: typeof row?.name === 'string' ? row.name : '',
      decimals: Number.isInteger(row?.decimals) ? row.decimals : null,
      verified: Boolean(row?.verified),
      initials: typeof row?.initials === 'string' ? row.initials : '?',
      raw: typeof row?.raw === 'bigint' ? row.raw : null,
      usdMicro,
      usdLabel: typeof usdMicro === 'bigint' ? (formatMicroUsd(usdMicro) || '') : '',
      program: knownProgram(row?.mint),
      mintShort: shortenAddress(row?.mint),
    };
  });
}

export function verifiedUsdTotal(rows) {
  return (Array.isArray(rows) ? rows : []).reduce((sum, row) => {
    if (!row?.verified || typeof row.usdMicro !== 'bigint' || row.usdMicro <= 0n) return sum;
    return sum + row.usdMicro;
  }, 0n);
}

export function holdingShareLabel(row, total) {
  if (!row?.verified || typeof row.usdMicro !== 'bigint' || row.usdMicro <= 0n) return '';
  if (typeof total !== 'bigint' || total <= 0n) return '';
  const bps = (row.usdMicro * 10000n) / total;
  const whole = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}%`;
}

export function withHoldingShares(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const total = verifiedUsdTotal(list);
  return list.map((row) => ({ ...row, share: holdingShareLabel(row, total) }));
}

export function filterHoldings(rows, { filter = 'all', hideSmall = false } = {}) {
  let list = Array.isArray(rows) ? rows : [];
  if (filter === 'verified') list = list.filter((row) => row?.verified);
  else if (filter === 'unverified') list = list.filter((row) => row && !row.verified);
  if (hideSmall) list = list.filter((row) => !isSmallHolding(row));
  return list;
}

function compareValue(left, right) {
  const leftMissing = typeof left.usdMicro !== 'bigint';
  const rightMissing = typeof right.usdMicro !== 'bigint';
  if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
  if (leftMissing || left.usdMicro === right.usdMicro) return 0;
  return left.usdMicro > right.usdMicro ? -1 : 1;
}

function compareAmount(left, right) {
  const leftOk = typeof left.raw === 'bigint' && Number.isInteger(left.decimals);
  const rightOk = typeof right.raw === 'bigint' && Number.isInteger(right.decimals);
  if (leftOk !== rightOk) return leftOk ? -1 : 1;
  if (!leftOk) return 0;
  const leftScaled = left.raw * (10n ** BigInt(right.decimals));
  const rightScaled = right.raw * (10n ** BigInt(left.decimals));
  if (leftScaled === rightScaled) return 0;
  return leftScaled > rightScaled ? -1 : 1;
}

function compareName(left, right) {
  const name = String(left.name || '').localeCompare(String(right.name || ''), 'en', { sensitivity: 'base' });
  if (name !== 0) return name;
  return String(left.symbol || '').localeCompare(String(right.symbol || ''), 'en', { sensitivity: 'base' });
}

export function sortHoldings(rows, mode = 'value') {
  const indexed = (Array.isArray(rows) ? rows : []).map((row, index) => ({ row, index }));
  const compare = mode === 'amount' ? compareAmount : mode === 'name' ? compareName : compareValue;
  indexed.sort((left, right) => {
    const order = compare(left.row, right.row);
    return order !== 0 ? order : left.index - right.index;
  });
  return indexed.map((item) => item.row);
}
