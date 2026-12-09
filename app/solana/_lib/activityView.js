import { shortenAddress } from './format';
import { isActivitySignature, sanitizeMemo } from './activity';

export const ACTIVITY_EXPLORER_HOST = 'https://solscan.io';
export const ACTIVITY_REFRESH_GAP_MS = 10_000;

const LABELS = new Set(['SOL transfer', 'Token transfer', 'Kamino', 'Unknown', 'Failed']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatActivityTime(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const minute = String(date.getUTCMinutes()).padStart(2, '0');
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCHours()}:${minute} UTC`;
}

export function activityInitials(symbol) {
  const clean = String(symbol || '').replace(/[^0-9A-Za-z]/g, '');
  if (!clean) return '?';
  return clean.slice(0, 2).toUpperCase();
}

export function filterActivityRows(rows, filter) {
  const list = Array.isArray(rows) ? rows : [];
  if (filter === 'sol') return list.filter((row) => row?.label === 'SOL transfer');
  if (filter === 'token') return list.filter((row) => row?.label === 'Token transfer');
  if (filter === 'failed') return list.filter((row) => row?.label === 'Failed');
  return list;
}

export function formatRelativeTime(ms, now) {
  const value = Number(ms);
  const clock = Number(now);
  if (!Number.isFinite(value) || value <= 0) return 'Time pending';
  if (!Number.isFinite(clock)) return 'Time pending';
  const delta = clock - value;
  if (delta < 0) return 'just now';
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return 'just now';
  if (delta < hour) {
    const count = Math.floor(delta / minute);
    return count === 1 ? '1 min ago' : `${count} min ago`;
  }
  if (delta < day) {
    const count = Math.floor(delta / hour);
    return count === 1 ? '1 hour ago' : `${count} hours ago`;
  }
  const count = Math.floor(delta / day);
  return count === 1 ? '1 day ago' : `${count} days ago`;
}

export function formatAbsoluteLocal(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function activityClockOnAddressChange(previousAddress, nextAddress) {
  if (previousAddress === nextAddress) return null;
  return { seenBalanceAt: 0, lastActivityAt: 0 };
}

export function refreshCooldown(lastAt, now, gap = ACTIVITY_REFRESH_GAP_MS) {
  const last = Number(lastAt);
  const clock = Number(now);
  if (!Number.isFinite(clock)) return { ready: false, secondsLeft: Math.ceil(gap / 1000) };
  if (!Number.isFinite(last) || last <= 0) return { ready: true, secondsLeft: 0 };
  const left = gap - (clock - last);
  if (left <= 0) return { ready: true, secondsLeft: 0 };
  return { ready: false, secondsLeft: Math.ceil(left / 1000) };
}

export function activityCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    incoming: list.filter((row) => row?.direction === 'in').length,
    outgoing: list.filter((row) => row?.direction === 'out').length,
    failed: list.filter((row) => row?.label === 'Failed').length,
  };
}

export function activityExplorerUrl(signature) {
  if (!isActivitySignature(signature)) return null;
  return `${ACTIVITY_EXPLORER_HOST}/tx/${signature}`;
}

export function activityRowView(row) {
  if (!row || typeof row !== 'object') return null;
  const label = LABELS.has(row.label) ? row.label : 'Unknown';
  const direction = row.direction === 'in' || row.direction === 'out' ? row.direction : null;
  const txSignature = isActivitySignature(row.txSignature) ? row.txSignature : null;
  const timeMs = Number.isFinite(Number(row.time)) && Number(row.time) > 0 ? Number(row.time) : null;
  return {
    key: txSignature || row.signature || label,
    time: formatActivityTime(row.time),
    timeMs,
    absoluteTime: formatAbsoluteLocal(row.time),
    tx: txSignature,
    signature: txSignature ? shortenAddress(txSignature) : (typeof row.signature === 'string' ? row.signature : ''),
    direction,
    amount: typeof row.amount === 'string' && row.amount ? row.amount : '',
    symbol: typeof row.symbol === 'string' && row.symbol ? row.symbol : '',
    name: row.unverified ? 'Unverified token' : (typeof row.name === 'string' ? row.name : ''),
    label,
    initials: activityInitials(row.symbol || row.name),
    href: activityExplorerUrl(txSignature),
    memo: sanitizeMemo(row.memo),
  };
}
