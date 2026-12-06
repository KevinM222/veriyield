import { shortenAddress } from './format';
import { isActivitySignature } from './activity';

export const ACTIVITY_EXPLORER_HOST = 'https://solscan.io';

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

export function activityExplorerUrl(signature) {
  if (!isActivitySignature(signature)) return null;
  return `${ACTIVITY_EXPLORER_HOST}/tx/${signature}`;
}

export function activityRowView(row) {
  if (!row || typeof row !== 'object') return null;
  const label = LABELS.has(row.label) ? row.label : 'Unknown';
  const direction = row.direction === 'in' || row.direction === 'out' ? row.direction : null;
  const txSignature = isActivitySignature(row.txSignature) ? row.txSignature : null;
  return {
    key: txSignature || row.signature || label,
    time: formatActivityTime(row.time),
    signature: txSignature ? shortenAddress(txSignature) : (typeof row.signature === 'string' ? row.signature : ''),
    direction,
    amount: typeof row.amount === 'string' && row.amount ? row.amount : '',
    symbol: typeof row.symbol === 'string' && row.symbol ? row.symbol : '',
    name: row.unverified ? 'Unverified token' : (typeof row.name === 'string' ? row.name : ''),
    label,
    initials: activityInitials(row.symbol || row.name),
    href: activityExplorerUrl(txSignature),
  };
}
