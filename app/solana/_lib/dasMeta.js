import { sanitizeTokenLabel, tokenInitials } from './tokenMeta';
import { shortenAddress } from './format';

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_IMAGE_CHARS = 512;

export function sanitizeDasImage(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_IMAGE_CHARS) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname || parsed.hostname.includes(' ')) return null;
  return parsed.toString();
}

export function parseDasAsset(item) {
  if (!item || typeof item !== 'object') return null;
  const mint = typeof item.id === 'string' ? item.id : (typeof item.mint === 'string' ? item.mint : '');
  if (!BASE58_ADDRESS.test(mint)) return null;
  const metadata = item.content?.metadata && typeof item.content.metadata === 'object'
    ? item.content.metadata
    : {};
  const links = item.content?.links && typeof item.content.links === 'object'
    ? item.content.links
    : {};
  const files = Array.isArray(item.content?.files) ? item.content.files : [];
  const symbol = sanitizeTokenLabel(metadata.symbol || item.token_info?.symbol || item.symbol, 12);
  const name = sanitizeTokenLabel(metadata.name || item.name, 32);
  const image = sanitizeDasImage(links.image)
    || sanitizeDasImage(files.find((file) => file && typeof file.uri === 'string')?.uri)
    || sanitizeDasImage(item.image);
  const decimals = Number.isInteger(item.token_info?.decimals)
    ? item.token_info.decimals
    : (Number.isInteger(item.decimals) ? item.decimals : null);
  return {
    mint,
    symbol: symbol || shortenAddress(mint),
    name: name || 'Unverified token',
    image,
    decimals: Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : null,
    initials: tokenInitials(symbol || mint.slice(0, 2)),
  };
}

export function parseDasAssetList(payload) {
  const items = Array.isArray(payload?.items)
    ? payload.items
    : Array.isArray(payload?.result?.items)
      ? payload.result.items
      : Array.isArray(payload)
        ? payload
        : [];
  const map = new Map();
  for (const item of items) {
    const parsed = parseDasAsset(item);
    if (parsed) map.set(parsed.mint, parsed);
  }
  return map;
}

export function applyDasMetadata(row, dasByMint) {
  if (!row || typeof row !== 'object') return row;
  const meta = dasByMint instanceof Map ? dasByMint.get(row.mint) : null;
  if (!meta) {
    return { ...row, image: null };
  }
  if (row.verified) {
    return { ...row, image: meta.image || null };
  }
  // Unverified mints keep the truncated mint, the Unverified label, and no remote image.
  // DAS symbol, name, and image are ignored so a fake mint cannot impersonate a listed token.
  return {
    ...row,
    symbol: row.symbol,
    name: 'Unverified token',
    decimals: row.decimals ?? meta.decimals,
    initials: row.initials,
    image: null,
  };
}
