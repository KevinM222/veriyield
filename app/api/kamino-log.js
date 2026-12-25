const URLISH = /https?:\/\/[^\s]+/gi;
const BASE58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;

export function sanitizeKaminoError(error) {
  const name = error && typeof error === 'object' && error.name ? String(error.name).slice(0, 80) : 'Error';
  let message = 'unknown';
  if (error && typeof error === 'object' && error.message) message = String(error.message);
  else if (error != null) message = String(error);
  message = message.replace(URLISH, '[url]').replace(BASE58, '[addr]').replace(/\s+/g, ' ').trim();
  if (!message) message = 'unknown';
  return { name, message: message.slice(0, 180) };
}

export function logKaminoFailure(route, step, error) {
  const clean = sanitizeKaminoError(error);
  console.error('[kamino]', route, step, clean.name, clean.message);
}
