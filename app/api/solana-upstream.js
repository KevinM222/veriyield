// Server-only upstream settings shared by the balance proxy and the activity route.
// The public fallback below is the one the balance proxy already used. No other host is added.

import { randomBytes } from 'crypto';
import { dasRpcUrl, readRpcUrls, serverRpcUrl } from './solana-rpc/_lib/selector';

function secretState() {
  const root = globalThis;
  if (!root.__veriyieldSolanaUpstream) {
    root.__veriyieldSolanaUpstream = { secret: null };
  }
  return root.__veriyieldSolanaUpstream;
}

// A configured secret is used as-is. A short one is rejected, not replaced.
// Production and preview require that secret. VERCEL=1 with no VERCEL_ENV fails
// closed too. Local dev may use a random key that lives only in this process.
export function proxySecret() {
  const raw = process.env.SOLANA_RPC_PROXY_SECRET;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length >= 32) return trimmed;
  if (trimmed.length > 0) return null;
  const env = process.env.VERCEL_ENV;
  if (process.env.VERCEL === '1' && !env) return null;
  if (env === 'production' || env === 'preview' || (env && env !== 'development')) return null;
  const state = secretState();
  if (!state.secret) state.secret = randomBytes(32).toString('hex');
  return state.secret;
}

export function rpcUrls() {
  return readRpcUrls();
}

export { dasRpcUrl };

// Optional simulation RPC. When unset or invalid, reuse the read RPC list.
export function simRpcUrls() {
  const sim = serverRpcUrl('SOLANA_SIM_RPC_URL');
  const urls = [];
  if (sim) urls.push(sim);
  for (const url of rpcUrls()) {
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

// Optional staked or SWQoS send RPC. When unset or invalid, fall back to the
// simulation list, then the read list. Unused while signing is disabled.
export function sendRpcUrls() {
  const send = serverRpcUrl('SOLANA_SEND_RPC_URL');
  const urls = [];
  if (send) urls.push(send);
  for (const url of simRpcUrls()) {
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}
