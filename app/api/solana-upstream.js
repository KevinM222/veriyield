// Server-only upstream settings shared by the balance proxy and the activity route.
// The public fallback below is the one the balance proxy already used. No other host is added.

import { randomBytes } from 'crypto';

const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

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

function serverRpcUrl(name) {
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

export function rpcUrls() {
  const primary = serverRpcUrl('SOLANA_RPC_URL');
  const fallback = serverRpcUrl('SOLANA_RPC_FALLBACK_URL');
  const urls = [];
  if (primary) urls.push(primary);
  if (fallback && fallback !== primary) urls.push(fallback);
  if (urls.length === 0) urls.push(PUBLIC_RPC);
  return urls;
}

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
