import { SOL_MINT, formatMicroUsd, valueMicroUsd } from './valuation';

function addRemainder(slices) {
  const used = slices.reduce((sum, slice) => sum + slice.bps, 0);
  if (slices.length === 0 || used >= 10000) return slices;
  const largest = slices.reduce((best, slice) => (slice.bps > best.bps ? slice : best), slices[0]);
  largest.bps += 10000 - used;
  return slices;
}

export function buildHeldAllocation({
  solRaw = null,
  rows = [],
  prices = {},
  solMint = SOL_MINT,
} = {}) {
  const parts = [];
  let unverified = 0;
  let unpriced = 0;

  function add(key, symbol, raw, decimals, price) {
    if (typeof raw !== 'bigint' || raw <= 0n) return;
    if (!Number.isInteger(decimals) || decimals < 0) {
      unpriced += 1;
      return;
    }
    const micro = valueMicroUsd(raw, decimals, price);
    if (micro == null || micro <= 0n) {
      unpriced += 1;
      return;
    }
    parts.push({ key, symbol: symbol || 'Token', micro });
  }

  if (typeof solRaw === 'bigint') add('sol', 'SOL', solRaw, 9, prices?.[solMint]);

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.raw !== 'bigint' || row.raw <= 0n) continue;
    if (row.verified !== true) {
      unverified += 1;
      continue;
    }
    add(row.mint || row.symbol, row.symbol, row.raw, row.decimals, prices?.[row.mint]);
  }

  const total = parts.reduce((sum, part) => sum + part.micro, 0n);
  const slices = addRemainder(parts.map((part) => ({
    key: part.key,
    symbol: part.symbol,
    usd: formatMicroUsd(part.micro),
    bps: total > 0n ? Number((part.micro * 10000n) / total) : 0,
  })));

  return {
    empty: slices.length === 0,
    unverified,
    unpriced,
    totalLabel: slices.length ? formatMicroUsd(total) : null,
    slices: slices.map((slice) => ({
      ...slice,
      percent: slice.bps === 0 ? '<0.01%' : `${(slice.bps / 100).toFixed(2)}%`,
      width: `${(slice.bps / 100).toFixed(2)}%`,
    })),
  };
}
