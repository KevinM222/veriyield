const URLISH = /https?:\/\/[^\s]+/gi;
const BASE58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;

function httpStatus(error) {
  const candidates = [
    error?.context?.statusCode,
    error?.context?.status,
    error?.statusCode,
    error?.status,
  ];
  for (const value of candidates) {
    const status = Number(value);
    if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
  }
  const message = error && typeof error === 'object' && error.message ? String(error.message) : String(error || '');
  const match = message.match(/\b(429|5\d\d)\b/);
  return match ? Number(match[1]) : null;
}

export function sanitizeKaminoError(error) {
  const name = error && typeof error === 'object' && error.name ? String(error.name).slice(0, 80) : 'Error';
  let message = 'unknown';
  if (error && typeof error === 'object' && error.message) message = String(error.message);
  else if (error != null) message = String(error);
  message = message.replace(URLISH, '[url]').replace(BASE58, '[addr]').replace(/\s+/g, ' ').trim();
  const status = httpStatus(error);
  if (status && !message.includes(String(status))) message = `HTTP ${status} ${message}`.trim();
  if (!message) message = 'unknown';
  return { name, message: message.slice(0, 180), status };
}

export function logKaminoFailure(route, step, error) {
  const clean = sanitizeKaminoError(error);
  if (clean.status) console.error('[kamino]', route, step, clean.name, clean.status, clean.message);
  else console.error('[kamino]', route, step, clean.name, clean.message);
}

export function isRetryableRpcError(error) {
  const status = httpStatus(error);
  if (status === 429 || (status != null && status >= 500)) return true;
  const message = error && typeof error === 'object' && error.message ? String(error.message) : String(error || '');
  return /429|too many requests|503|502|504/i.test(message);
}

export function retryAfterMs(error) {
  const headers = error?.context?.headers || error?.headers || null;
  let raw = null;
  if (headers && typeof headers.get === 'function') raw = headers.get('retry-after');
  else if (headers && typeof headers === 'object') raw = headers['retry-after'] || headers['Retry-After'];
  if (raw == null && error?.context?.retryAfter != null) raw = error.context.retryAfter;
  if (raw == null || raw === '') return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), 8_000);
}

export function isBusyError(error) {
  return isRetryableRpcError(error);
}
