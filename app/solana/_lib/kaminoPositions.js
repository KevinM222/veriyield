import { formatRate, formatUiAmount, formatUsd, isAddress } from './kaminoView';
import { SOLANA_TOKENS } from './tokens';

export const HEALTH_HEALTHY = 'healthy';
export const HEALTH_WATCH = 'watch';
export const HEALTH_LIQUIDATABLE = 'liquidatable';
export const HEALTH_UNKNOWN = 'unknown';

const WATCH_RATIO = 0.9;

function asNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function plainDecimal(number) {
  if (!Number.isFinite(number) || number < 0) return null;
  return number.toFixed(8).replace(/\.?0+$/, '');
}

function formatSignedUsd(value) {
  const number = asNumber(value);
  if (number == null) return null;
  if (number < 0) {
    const formatted = formatUsd(String(-number));
    return formatted ? `-${formatted}` : null;
  }
  return formatUsd(typeof value === 'number' ? String(value) : value);
}

function tokenByMint(tokens) {
  const map = new Map();
  for (const token of tokens || []) {
    if (token?.mint && token.symbol) map.set(token.mint, token);
  }
  return map;
}

function positionRow(row, tokens) {
  if (!row || typeof row !== 'object') return null;
  const mint = typeof row.mint === 'string' ? row.mint : '';
  const known = tokenByMint(tokens).get(mint);
  const symbol = known?.symbol
    || (typeof row.symbol === 'string' && row.symbol.trim() ? row.symbol.trim() : 'Token');
  const amountExact = plainDecimal(asNumber(row.amount));
  const amount = amountExact ? formatUiAmount(amountExact) : null;
  if (!amount) return null;
  const usdNumber = asNumber(row.usd);
  return {
    mint: isAddress(mint) ? mint : null,
    symbol,
    amount,
    amountExact,
    usd: usdNumber == null ? null : formatUsd(String(usdNumber)),
    usdNumber,
  };
}

export function healthFromStats(ltv, liquidationLtv, borrowedUsd) {
  const loan = asNumber(ltv);
  const liquidation = asNumber(liquidationLtv);
  const borrowed = asNumber(borrowedUsd);
  if (borrowed == null || borrowed <= 0) {
    return { health: HEALTH_HEALTHY, healthLabel: 'Healthy' };
  }
  if (loan == null || liquidation == null || liquidation <= 0) {
    return { health: HEALTH_UNKNOWN, healthLabel: 'Health unavailable' };
  }
  if (loan >= liquidation) {
    return { health: HEALTH_LIQUIDATABLE, healthLabel: 'Liquidation risk' };
  }
  if (loan >= liquidation * WATCH_RATIO) {
    return { health: HEALTH_WATCH, healthLabel: 'Watch' };
  }
  return { health: HEALTH_HEALTHY, healthLabel: 'Healthy' };
}

export function obligationFromSnapshot(snapshot, tokens = SOLANA_TOKENS) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  if (!isAddress(snapshot.address)) return null;
  const deposits = [];
  const borrows = [];
  let partial = Boolean(snapshot.partial);
  for (const row of Array.isArray(snapshot.deposits) ? snapshot.deposits : []) {
    const mapped = positionRow(row, tokens);
    if (!mapped) {
      partial = true;
      continue;
    }
    if (mapped.usdNumber == null) partial = true;
    deposits.push(mapped);
  }
  for (const row of Array.isArray(snapshot.borrows) ? snapshot.borrows : []) {
    const mapped = positionRow(row, tokens);
    if (!mapped) {
      partial = true;
      continue;
    }
    if (mapped.usdNumber == null) partial = true;
    borrows.push(mapped);
  }
  if (deposits.length === 0 && borrows.length === 0) {
    const rawDeposits = Array.isArray(snapshot.deposits) ? snapshot.deposits : [];
    const rawBorrows = Array.isArray(snapshot.borrows) ? snapshot.borrows : [];
    if (rawDeposits.length === 0 && rawBorrows.length === 0 && !partial) {
      return {
        id: snapshot.address,
        deposits: [],
        borrows: [],
        depositedUsd: formatUsd('0'),
        borrowedUsd: formatUsd('0'),
        netValueUsd: formatUsd('0'),
        ltv: formatRate('0'),
        borrowLimitUsd: formatUsd('0'),
        liquidationLtv: formatRate('0'),
        health: HEALTH_HEALTHY,
        healthLabel: 'Healthy',
        partial: false,
        empty: true,
      };
    }
    return null;
  }

  const depositedUsd = asNumber(snapshot.depositedUsd);
  const borrowedUsd = asNumber(snapshot.borrowedUsd);
  const netValueUsd = asNumber(snapshot.netValueUsd);
  const ltv = asNumber(snapshot.ltv);
  const borrowLimitUsd = asNumber(snapshot.borrowLimitUsd);
  const liquidationLtv = asNumber(snapshot.liquidationLtv);
  if (
    depositedUsd == null
    || borrowedUsd == null
    || netValueUsd == null
    || ltv == null
    || borrowLimitUsd == null
    || liquidationLtv == null
  ) {
    partial = true;
  }
  const health = healthFromStats(ltv, liquidationLtv, borrowedUsd);
  if (health.health === HEALTH_UNKNOWN) partial = true;

  return {
    id: snapshot.address,
    deposits,
    borrows,
    depositedUsd: depositedUsd == null ? null : formatUsd(String(depositedUsd)),
    borrowedUsd: borrowedUsd == null ? null : formatUsd(String(borrowedUsd)),
    netValueUsd: netValueUsd == null ? null : formatSignedUsd(netValueUsd),
    ltv: ltv == null ? null : formatRate(String(ltv)),
    borrowLimitUsd: borrowLimitUsd == null ? null : formatUsd(String(borrowLimitUsd)),
    liquidationLtv: liquidationLtv == null ? null : formatRate(String(liquidationLtv)),
    health: health.health,
    healthLabel: health.healthLabel,
    partial,
  };
}

export function positionsView(snapshots, tokens = SOLANA_TOKENS) {
  const obligations = [];
  let partial = false;
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const row = obligationFromSnapshot(snapshot, tokens);
    if (!row) {
      if (snapshot) partial = true;
      continue;
    }
    if (row.empty) continue;
    if (row.partial) partial = true;
    obligations.push(row);
  }
  let positionState = 'empty';
  if (obligations.length > 0) positionState = partial ? 'degraded' : 'ready';
  else if (partial) positionState = 'degraded';
  return { obligations, partial, positionState };
}
