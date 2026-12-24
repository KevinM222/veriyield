// Server-only Solana RPC selector. Read URLs stay separate from simulation and send.
// The public mainnet fallback is the existing constant. No other host is added here.

const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

const DAS_METHODS = new Set(['getAssetsByOwner']);

export function serverRpcUrl(name) {
  if (!name || name.startsWith('NEXT_PUBLIC_')) return null;
  const raw = process.env[name];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const localhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol === 'https:') return parsed.toString();
  if (parsed.protocol === 'http:' && localhost) return parsed.toString();
  return null;
}

export function publicRpcUrl() {
  return PUBLIC_RPC;
}

// Reads: SOLANA_RPC_URL, then SOLANA_RPC_FALLBACK_URL, then the public fallback.
export function readRpcUrls() {
  const primary = serverRpcUrl('SOLANA_RPC_URL');
  const fallback = serverRpcUrl('SOLANA_RPC_FALLBACK_URL');
  const urls = [];
  if (primary) urls.push(primary);
  if (fallback && fallback !== primary) urls.push(fallback);
  if (urls.length === 0) urls.push(PUBLIC_RPC);
  return urls;
}

// Optional Helius-compatible DAS endpoint. Used only for DAS methods.
export function dasRpcUrl() {
  return serverRpcUrl('SOLANA_DAS_RPC_URL');
}

export function isDasMethod(method) {
  return DAS_METHODS.has(method);
}

export function rpcUrlsForRead(method) {
  if (isDasMethod(method)) {
    const das = dasRpcUrl();
    return das ? [das] : [];
  }
  return readRpcUrls();
}
