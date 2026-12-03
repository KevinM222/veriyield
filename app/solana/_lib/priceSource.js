import { SOLANA_TOKENS } from './tokens';
import { SOL_MINT } from './valuation';

// Jupiter Price API v3. Keyless reads are documented for light use.
// SOLANA_PRICE_API_BASE is optional. Unset uses this public host.
// Any other origin disables the fetch instead of calling a different server.
export const PRICE_HOST = 'api.jup.ag';

export function priceMints() {
  return [SOL_MINT, ...SOLANA_TOKENS.map((token) => token.mint)];
}

export function resolvePriceOrigin(envValue) {
  if (envValue == null || String(envValue).trim() === '') return `https://${PRICE_HOST}`;
  let url;
  try {
    url = new URL(String(envValue).trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.host !== PRICE_HOST) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  return url.origin;
}

export function priceReadPath() {
  return `/price/v3?ids=${priceMints().join(',')}`;
}

export function isAllowedPricePath(pathname) {
  return pathname === priceReadPath();
}

export function parsePriceBook(payload) {
  const book = {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return book;
  const allowed = new Set(priceMints());
  for (const mint of allowed) {
    const row = payload[mint];
    const price = row?.usdPrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) continue;
    book[mint] = price.toFixed(8).replace(/\.?0+$/, '');
  }
  return book;
}
