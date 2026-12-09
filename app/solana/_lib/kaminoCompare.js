import { detailLines } from './kaminoDetails';

export const COMPARE_STORAGE_KEY = 'veriyield.solana.compare';
export const MAX_COMPARE = 3;
export const NOT_PROVIDED = 'Not provided';
const MAX_STORED_CHARS = 1024;
const COMPARE_KEY = /^(Lend|Earn):[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isCompareKey(value) {
  return typeof value === 'string' && COMPARE_KEY.test(value);
}

function apyValue(product) {
  const text = String(product?.supplyApyDecimal ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function listProducts(products, { kind = 'all', symbol = 'all', sort = 'apy' } = {}) {
  const rows = (Array.isArray(products) ? products : []).filter((product) => {
    if (!product?.id) return false;
    if (kind !== 'all' && product.kind !== kind) return false;
    if (symbol !== 'all' && product.symbol !== symbol) return false;
    return true;
  });
  const copy = [...rows];
  copy.sort((left, right) => {
    if (sort === 'tvl') {
      const delta = (Number(right.tvlNumber) || 0) - (Number(left.tvlNumber) || 0);
      if (delta !== 0) return delta;
    } else if (sort === 'name') {
      const byName = String(left.name || '').localeCompare(String(right.name || ''));
      if (byName !== 0) return byName;
    } else {
      const leftApy = apyValue(left);
      const rightApy = apyValue(right);
      if (leftApy == null && rightApy != null) return 1;
      if (leftApy != null && rightApy == null) return -1;
      if (leftApy != null && rightApy != null && leftApy !== rightApy) return rightApy - leftApy;
    }
    const byName = String(left.name || '').localeCompare(String(right.name || ''));
    if (byName !== 0) return byName;
    return String(left.kind || '').localeCompare(String(right.kind || ''));
  });
  return copy;
}

export function parseCompareStore(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_STORED_CHARS) return [];
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const source = Array.isArray(data) ? data : (data && Array.isArray(data.ids) ? data.ids : null);
  if (!source) return [];
  const ids = [];
  for (const id of source) {
    if (ids.length >= MAX_COMPARE) break;
    if (!isCompareKey(id) || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids;
}

export function loadCompare(storage) {
  try {
    return parseCompareStore(storage.getItem(COMPARE_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveCompare(storage, ids) {
  try {
    const clean = parseCompareStore(JSON.stringify(Array.isArray(ids) ? ids : []));
    storage.setItem(COMPARE_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function toggleComparePick(current, key) {
  const list = parseCompareStore(JSON.stringify(Array.isArray(current) ? current : []));
  if (!isCompareKey(key)) return list;
  if (list.includes(key)) return list.filter((item) => item !== key);
  if (list.length >= MAX_COMPARE) return list;
  return [...list, key];
}

export function retainCompare(ids, products) {
  const stored = parseCompareStore(JSON.stringify(Array.isArray(ids) ? ids : []));
  if (!Array.isArray(products)) return stored;
  const known = new Set(products.filter((product) => product?.id).map((product) => `${product.kind}:${product.id}`));
  return stored.filter((id) => known.has(id));
}

function provided(value) {
  return typeof value === 'string' && value ? value : NOT_PROVIDED;
}

export function compareColumns(product) {
  const lines = detailLines(product?.details);
  return [
    { key: 'type', label: 'Type', value: product?.kind === 'Earn' || product?.kind === 'Lend' ? product.kind : NOT_PROVIDED },
    { key: 'token', label: 'Token', value: provided(product?.symbol) },
    { key: 'apy', label: 'APY', value: provided(product?.supplyApy) },
    { key: 'tvl', label: 'TVL', value: provided(product?.tvlUsd) },
    ...lines.map((line) => ({ key: line.key, label: line.label, value: provided(line.value) })),
  ];
}
