import { SOLANA_WALLET_STORAGE_KEY } from './mobileWallet';

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SESSION_TIMEOUT_MS = 12_000;

export function isBoundWalletAddress(value) {
  return typeof value === 'string' && BASE58_ADDRESS.test(value);
}

export function savedWalletAddress() {
  if (typeof window === 'undefined') return '';
  try {
    const saved = window.localStorage.getItem(SOLANA_WALLET_STORAGE_KEY);
    if (typeof saved !== 'string') return '';
    const splitAt = saved.indexOf(':');
    const address = splitAt > 0 ? saved.slice(splitAt + 1) : '';
    return isBoundWalletAddress(address) ? address : '';
  } catch {
    return '';
  }
}

export function boundWalletAddress(preferred) {
  if (isBoundWalletAddress(preferred)) return preferred;
  return savedWalletAddress();
}

export function sessionRefreshPath(preferred) {
  const wallet = boundWalletAddress(preferred);
  return wallet ? `/api/solana-rpc?wallet=${encodeURIComponent(wallet)}` : '/api/solana-rpc';
}

export async function refreshRpcSession(preferred) {
  return fetch(sessionRefreshPath(preferred), {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
  });
}
