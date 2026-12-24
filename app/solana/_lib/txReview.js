import { decodeSimulationError, decodeTransactionError, summarizeLogs } from './txErrors';

function asNumber(value) {
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

export function lamportBalanceChanges(preBalances, postBalances) {
  if (!Array.isArray(preBalances) || !Array.isArray(postBalances)) return [];
  const length = Math.min(preBalances.length, postBalances.length);
  const changes = [];
  for (let i = 0; i < length; i += 1) {
    const before = asNumber(preBalances[i]);
    const after = asNumber(postBalances[i]);
    if (before == null || after == null || before === after) continue;
    changes.push({
      index: i,
      kind: 'sol',
      before,
      after,
      delta: after - before,
    });
  }
  return changes;
}

function tokenKey(row) {
  if (!row || typeof row !== 'object') return null;
  const mint = row.mint != null ? String(row.mint) : '';
  const owner = row.owner != null ? String(row.owner) : '';
  const index = row.accountIndex != null ? String(row.accountIndex) : '';
  if (!mint && !owner && !index) return null;
  return `${index}|${mint}|${owner}`;
}

function tokenAmount(row) {
  const raw = row?.uiTokenAmount?.amount ?? row?.amount;
  return asNumber(raw);
}

export function tokenBalanceChanges(preTokenBalances, postTokenBalances) {
  const before = new Map();
  const after = new Map();
  for (const row of Array.isArray(preTokenBalances) ? preTokenBalances : []) {
    const key = tokenKey(row);
    if (key) before.set(key, row);
  }
  for (const row of Array.isArray(postTokenBalances) ? postTokenBalances : []) {
    const key = tokenKey(row);
    if (key) after.set(key, row);
  }
  const keys = new Set([...before.keys(), ...after.keys()]);
  const changes = [];
  for (const key of keys) {
    const prev = before.get(key);
    const next = after.get(key);
    const start = tokenAmount(prev) ?? 0;
    const end = tokenAmount(next) ?? 0;
    if (start === end) continue;
    const sample = next || prev;
    changes.push({
      kind: 'token',
      mint: sample?.mint ? String(sample.mint) : null,
      owner: sample?.owner ? String(sample.owner) : null,
      before: start,
      after: end,
      delta: end - start,
    });
  }
  return changes;
}

export function describeAction({ action, amount, symbol } = {}) {
  const verb = typeof action === 'string' && action ? action : 'transaction';
  const qty = typeof amount === 'string' && amount ? amount : '';
  const token = typeof symbol === 'string' && symbol ? symbol : '';
  if (qty && token) return `${verb} ${qty} ${token}`;
  if (qty) return `${verb} ${qty}`;
  return verb;
}

export function buildPreSignReview({
  action,
  amount,
  symbol,
  version,
  simulation,
  unitsConsumed,
  suggestedComputeUnitLimit,
  loadedAccountsDataSizeLimit,
  priorityFee,
  lastValidBlockHeight,
  signPath,
} = {}) {
  const value = simulation?.value || simulation || {};
  const success = value.err == null && simulation?.success !== false;
  const error = success ? null : decodeSimulationError(value.err, value.logs) || decodeTransactionError(value.err, value.logs);
  return {
    summary: describeAction({ action, amount, symbol }),
    success,
    error,
    version: version ?? 0,
    unitsConsumed: unitsConsumed ?? asNumber(value.unitsConsumed),
    suggestedComputeUnitLimit: suggestedComputeUnitLimit ?? null,
    loadedAccountsDataSize: asNumber(value.loadedAccountsDataSize),
    loadedAccountsDataSizeLimit: loadedAccountsDataSizeLimit ?? null,
    feeLamports: asNumber(value.fee),
    priorityFee: priorityFee || null,
    lastValidBlockHeight: lastValidBlockHeight != null ? String(lastValidBlockHeight) : null,
    balanceChanges: [
      ...lamportBalanceChanges(value.preBalances, value.postBalances),
      ...tokenBalanceChanges(value.preTokenBalances, value.postTokenBalances),
    ],
    signPath: signPath || null,
    signingEnabled: false,
    logsSummary: summarizeLogs(value.logs),
  };
}
