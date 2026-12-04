import { SOL_MINT, formatMicroUsd, uiToRaw, valueMicroUsd } from './valuation';

function addRemainder(slices) {
  const used = slices.reduce((sum, slice) => sum + slice.bps, 0);
  if (slices.length === 0 || used >= 10000) return slices;
  const largest = slices.reduce((best, slice) => (slice.bps > best.bps ? slice : best), slices[0]);
  largest.bps += 10000 - used;
  return slices;
}

function shareLabel(bps) {
  return {
    bps,
    percent: bps === 0 ? '<0.01%' : `${(bps / 100).toFixed(2)}%`,
    width: `${(bps / 100).toFixed(2)}%`,
  };
}

function matchedProduct(position, products) {
  if (!position?.id) return null;
  const kind = position.kind === 'Earn' ? 'earn' : 'lend';
  return (products || []).find((product) => `${product?.id}:${kind}` === position.id) || null;
}

export function buildHeldAllocation({
  solRaw = null,
  rows = [],
  prices = {},
  solMint = SOL_MINT,
  positions = [],
  products = [],
  tokens = [],
} = {}) {
  const parts = [];
  let unverified = 0;
  let unpriced = 0;
  let unvaluedPositions = 0;

  function add(key, symbol, raw, decimals, price, source) {
    if (typeof raw !== 'bigint' || raw <= 0n) return false;
    if (!Number.isInteger(decimals) || decimals < 0) return false;
    const micro = valueMicroUsd(raw, decimals, price);
    if (micro == null || micro <= 0n) return false;
    parts.push({ key, symbol: symbol || 'Token', micro, source });
    return true;
  }

  if (typeof solRaw === 'bigint' && !add('sol', 'SOL', solRaw, 9, prices?.[solMint], 'Wallet') && solRaw > 0n) {
    unpriced += 1;
  }

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.raw !== 'bigint' || row.raw <= 0n) continue;
    if (row.verified !== true) {
      unverified += 1;
      continue;
    }
    if (!add(row.mint || row.symbol, row.symbol, row.raw, row.decimals, prices?.[row.mint], 'Wallet')) {
      unpriced += 1;
    }
  }

  for (const position of Array.isArray(positions) ? positions : []) {
    const product = matchedProduct(position, products);
    const token = (tokens || []).find((item) => item?.symbol === product?.symbol && item?.decimals === product?.decimals);
    const raw = token ? uiToRaw(position?.depositedExact, token.decimals) : null;
    const priced = token && raw != null && add(`kamino:${position.id}`, token.symbol, raw, token.decimals, prices?.[token.mint], 'Kamino');
    if (!priced) unvaluedPositions += 1;
  }

  const total = parts.reduce((sum, part) => sum + part.micro, 0n);
  const walletMicro = parts.filter((part) => part.source === 'Wallet').reduce((sum, part) => sum + part.micro, 0n);
  const kaminoMicro = parts.filter((part) => part.source === 'Kamino').reduce((sum, part) => sum + part.micro, 0n);
  const slices = addRemainder(parts.map((part) => ({
    key: part.key,
    symbol: part.symbol,
    source: part.source,
    usd: formatMicroUsd(part.micro),
    bps: total > 0n ? Number((part.micro * 10000n) / total) : 0,
  })));
  let walletBps = total > 0n ? Number((walletMicro * 10000n) / total) : 0;
  let kaminoBps = total > 0n ? Number((kaminoMicro * 10000n) / total) : 0;
  const splitUsed = walletBps + kaminoBps;
  if (total > 0n && splitUsed < 10000) {
    if (walletMicro >= kaminoMicro) walletBps += 10000 - splitUsed;
    else kaminoBps += 10000 - splitUsed;
  }
  const walletShare = shareLabel(walletBps);
  const kaminoShare = shareLabel(kaminoBps);

  return {
    empty: slices.length === 0,
    unverified,
    unpriced,
    unvaluedPositions,
    totalLabel: slices.length ? formatMicroUsd(total) : null,
    split: slices.length ? {
      wallet: { ...walletShare, usd: formatMicroUsd(walletMicro) },
      kamino: { ...kaminoShare, usd: formatMicroUsd(kaminoMicro) },
    } : null,
    slices: slices.map((slice) => ({
      ...slice,
      ...shareLabel(slice.bps),
    })),
  };
}
