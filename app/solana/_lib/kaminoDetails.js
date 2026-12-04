import { shortenAddress } from './format';
import { formatRate, formatUiAmount, formatUsd, isAddress } from './kaminoView';

export const WITHDRAWAL_NOTE = 'Withdrawals depend on available liquidity. If liquidity is in use, a withdrawal can be limited to what is available. Supply and borrow rates are variable and delayed.';

export const DETAIL_FIELDS = [
  ['supplyApy', 'Supply APY'],
  ['borrowApy', 'Borrow APY'],
  ['utilization', 'Utilization'],
  ['totalSupplied', 'Total supplied'],
  ['suppliedUsd', 'Supplied value'],
  ['totalBorrowed', 'Total borrowed'],
  ['borrowedUsd', 'Borrowed value'],
  ['available', 'Available liquidity'],
  ['availableUsd', 'Available value'],
  ['maxLtv', 'Max LTV'],
];

function sourceOf(row) {
  return row && typeof row === 'object' && !Array.isArray(row) ? row : {};
}

function presentRate(value) {
  const text = formatRate(value);
  if (!text || text.startsWith('-')) return null;
  return text;
}

function presentAmount(value) {
  if (value == null || value === '') return null;
  return formatUiAmount(value);
}

function firstPresent(primary, fallback) {
  if (primary != null && primary !== '') return primary;
  return fallback;
}

export function detailFromReserve(row) {
  const source = sourceOf(row);
  return {
    supplyApy: presentRate(source.supplyApy),
    borrowApy: presentRate(source.borrowApy),
    utilization: null,
    totalSupplied: presentAmount(source.totalSupply),
    suppliedUsd: formatUsd(source.totalSupplyUsd),
    totalBorrowed: presentAmount(source.totalBorrow),
    borrowedUsd: formatUsd(source.totalBorrowUsd),
    available: null,
    availableUsd: null,
    maxLtv: presentRate(source.maxLtv),
    subjectLabel: 'Reserve',
    subject: isAddress(source.reserve) ? shortenAddress(source.reserve) : null,
  };
}

export function detailFromVault(row, address) {
  const source = sourceOf(row);
  const holdings = sourceOf(source.holdings);
  const apy = sourceOf(source.apy);
  return {
    supplyApy: presentRate(apy.total),
    borrowApy: null,
    utilization: presentRate(source.utilizationRatio),
    totalSupplied: presentAmount(holdings.totalAumIncludingFees),
    suppliedUsd: formatUsd(holdings.totalAumIncludingFeesUsd),
    totalBorrowed: null,
    borrowedUsd: null,
    available: presentAmount(firstPresent(holdings.available, source.instantLiquidity)),
    availableUsd: formatUsd(firstPresent(holdings.availableUsd, source.instantLiquidityUsd)),
    maxLtv: null,
    subjectLabel: 'Vault',
    subject: isAddress(address) ? shortenAddress(address) : null,
  };
}

export function detailLines(details) {
  const source = sourceOf(details);
  const lines = DETAIL_FIELDS.map(([key, label]) => {
    const value = source[key];
    return { key, label, value: typeof value === 'string' && value ? value : null };
  });
  lines.push({
    key: 'subject',
    label: typeof source.subjectLabel === 'string' && source.subjectLabel ? source.subjectLabel : 'Market',
    value: typeof source.subject === 'string' && source.subject ? source.subject : null,
  });
  return lines;
}
