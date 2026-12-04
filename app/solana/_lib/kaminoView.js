import { shortenAddress } from './format';
import { detailFromReserve, detailFromVault } from './kaminoDetails';

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const UI_AMOUNT = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

export const MIN_RESERVE_TVL_USD = 1000;
export const MIN_VAULT_TVL_USD = 10000;

export function isAddress(value) {
  return typeof value === 'string' && ADDRESS.test(value);
}

function plainDecimal(number) {
  if (!Number.isFinite(number) || number < 0) return null;
  return number.toFixed(8).replace(/\.?0+$/, '');
}

function asNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function formatRate(value) {
  const number = asNumber(value);
  if (number == null) return null;
  const percent = number * 100;
  if (percent > 0 && percent < 0.005) return '<0.01%';
  const abs = Math.abs(percent);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return `${percent.toFixed(digits)}%`;
}

export function formatUsd(value) {
  const number = asNumber(value);
  if (number == null || number < 0) return null;
  if (number === 0) return '$0';
  if (number >= 1e9) return `$${(number / 1e9).toFixed(2)}B`;
  if (number >= 1e6) return `$${(number / 1e6).toFixed(2)}M`;
  if (number >= 1000) {
    return `$${Math.round(number).toLocaleString('en-US')}`;
  }
  if (number < 0.01) return '<$0.01';
  return `$${number.toFixed(2)}`;
}

export function formatUiAmount(value) {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!UI_AMOUNT.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const padded = `${frac}00000`.slice(0, 5);
  let rounded = BigInt(padded.slice(0, 4));
  if (padded[4] >= '5') rounded += 1n;
  let wholeOut = BigInt(whole);
  if (rounded >= 10000n) {
    rounded = 0n;
    wholeOut += 1n;
  }
  const dust = wholeOut === 0n && rounded === 0n && (whole !== '0' || /[1-9]/.test(frac));
  if (dust) return '<0.0001';
  const grouped = wholeOut.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${grouped}.${rounded.toString().padStart(4, '0')}`;
}

function rateText(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return String(value);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) ? text : null;
}

function tokenByMint(tokens) {
  const map = new Map();
  for (const token of tokens || []) {
    if (token?.mint && token.symbol) map.set(token.mint, token);
  }
  return map;
}

function keepLargestOrAbove(rows, minimum) {
  const bySymbol = new Map();
  for (const row of rows) {
    const list = bySymbol.get(row.symbol) || [];
    list.push(row);
    bySymbol.set(row.symbol, list);
  }
  const kept = [];
  for (const list of bySymbol.values()) {
    const notable = list.filter((row) => row.tvl >= minimum);
    const chosen = notable.length > 0 ? notable : list.slice(0, 1);
    kept.push(...chosen);
  }
  return kept;
}

function productName(row, duplicates) {
  const kind = row.kind === 'Earn' ? 'earn' : 'lend';
  const base = `${row.symbol} ${kind}`;
  if ((duplicates.get(`${row.symbol}:${row.kind}`) || 0) < 2) return base;
  return `${base} · ${shortenAddress(row.id)}`;
}

export function selectProducts(reserves, vaultStats, tokens, options = {}) {
  const minReserve = options.minReserveUsd ?? MIN_RESERVE_TVL_USD;
  const minVault = options.minVaultUsd ?? MIN_VAULT_TVL_USD;
  const known = tokenByMint(tokens);
  const order = new Map((tokens || []).map((token, index) => [token.symbol, index]));
  const candidates = [];

  for (const row of Array.isArray(reserves) ? reserves : []) {
    const token = known.get(row?.liquidityTokenMint);
    const tvl = asNumber(row?.totalSupplyUsd);
    if (!token || tvl == null || tvl < 0 || !isAddress(row?.reserve)) continue;
    candidates.push({
      id: row.reserve,
      kind: 'Lend',
      symbol: token.symbol,
      tokenName: token.name || token.symbol,
      tvl,
      supplyApy: formatRate(row.supplyApy),
      supplyApyDecimal: rateText(row.supplyApy),
      decimals: token.decimals,
      details: detailFromReserve(row),
    });
  }

  const stats = vaultStats && typeof vaultStats === 'object' && !Array.isArray(vaultStats) ? vaultStats : {};
  const vaultCandidates = [];
  for (const [address, row] of Object.entries(stats)) {
    const token = known.get(row?.token);
    const tvl = asNumber(row?.holdings?.totalAumIncludingFeesUsd);
    if (!token || tvl == null || tvl < 0 || !isAddress(address)) continue;
    vaultCandidates.push({
      id: address,
      kind: 'Earn',
      symbol: token.symbol,
      tokenName: token.name || token.symbol,
      tvl,
      supplyApy: formatRate(row?.apy?.total),
      supplyApyDecimal: rateText(row?.apy?.total),
      decimals: token.decimals,
      details: detailFromVault(row, address),
    });
  }
  vaultCandidates.sort((left, right) => right.tvl - left.tvl);
  const largestVault = new Map();
  for (const row of vaultCandidates) {
    if (!largestVault.has(row.symbol)) largestVault.set(row.symbol, row);
  }

  const selected = [
    ...keepLargestOrAbove(candidates, minReserve),
    ...[...largestVault.values()].filter((row) => row.tvl >= minVault),
  ];
  const duplicates = new Map();
  for (const row of selected) {
    const key = `${row.symbol}:${row.kind}`;
    duplicates.set(key, (duplicates.get(key) || 0) + 1);
  }
  return selected
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      symbol: row.symbol,
      tokenName: row.tokenName,
      name: productName(row, duplicates),
      decimals: row.decimals,
      supplyApy: row.supplyApy,
      supplyApyDecimal: row.supplyApyDecimal,
      tvlUsd: formatUsd(row.tvl),
      tvlNumber: row.tvl,
      details: row.details || null,
    }))
    .sort((left, right) => {
      const symbolOrder = (order.get(left.symbol) ?? 99) - (order.get(right.symbol) ?? 99);
      if (symbolOrder !== 0) return symbolOrder;
      if (left.kind !== right.kind) return left.kind === 'Lend' ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
}

export function lendDepositTargets(obligations, limit = 6) {
  const targets = [];
  let truncated = false;
  for (const item of Array.isArray(obligations) ? obligations : []) {
    if (!isAddress(item?.obligationAddress)) continue;
    const deposits = item?.state?.deposits;
    if (!Array.isArray(deposits)) continue;
    for (const deposit of deposits) {
      if (!isAddress(deposit?.depositReserve)) continue;
      if (String(deposit.depositedAmount ?? '0') === '0') continue;
      if (targets.length >= limit) {
        truncated = true;
        return { targets, truncated };
      }
      targets.push({
        obligation: item.obligationAddress,
        reserve: deposit.depositReserve,
      });
    }
  }
  return { targets, truncated };
}

export function positionFromHistory(reserve, history) {
  if (!reserve || !isAddress(reserve.reserve) || !Array.isArray(history) || history.length === 0) return null;
  const last = history[history.length - 1];
  const deposited = formatUiAmount(last?.tokenAmount);
  if (!deposited) return null;
  const symbol = typeof reserve.liquidityToken === 'string' && reserve.liquidityToken.trim()
    ? reserve.liquidityToken.trim()
    : 'Token';
  return {
    id: `${reserve.reserve}:lend`,
    kind: 'Lend',
    symbol,
    name: `${symbol} lend`,
    deposited,
    depositedExact: typeof last?.tokenAmount === 'string' ? last.tokenAmount.trim() : null,
    valueUsd: formatUsd(last?.usdAmount),
    earnedUsd: formatUsd(last?.cumulativeInterestEarnedUsd),
  };
}

export function earnPositions(positions, vaultStats, tokens) {
  const stats = vaultStats && typeof vaultStats === 'object' && !Array.isArray(vaultStats) ? vaultStats : {};
  const known = tokenByMint(tokens);
  const rows = [];
  for (const position of Array.isArray(positions) ? positions : []) {
    if (!isAddress(position?.vaultAddress)) continue;
    const vault = stats[position.vaultAddress];
    const shares = asNumber(position.totalShares);
    const perShare = asNumber(vault?.tokensPerShare);
    const sharePrice = asNumber(vault?.sharePrice);
    if (!vault || shares == null || shares <= 0 || perShare == null) continue;
    const depositedExact = plainDecimal(shares * perShare);
    const deposited = formatUiAmount(depositedExact);
    if (!deposited) continue;
    const token = known.get(vault.token);
    const symbol = token?.symbol || 'Earn';
    rows.push({
      id: `${position.vaultAddress}:earn`,
      kind: 'Earn',
      symbol,
      name: token ? `${symbol} earn` : `Earn · ${shortenAddress(position.vaultAddress)}`,
      deposited,
      depositedExact,
      valueUsd: sharePrice == null ? null : formatUsd(plainDecimal(shares * sharePrice)),
      earnedUsd: null,
    });
  }
  return rows;
}

export function latestEarnedUsd(history) {
  if (!Array.isArray(history) || history.length === 0) return null;
  return formatUsd(history[history.length - 1]?.cumulativeInterestEarnedUsd);
}
