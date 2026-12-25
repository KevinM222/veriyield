import assert from 'node:assert/strict';
import test from 'node:test';
import { resetClientReads } from '../app/solana/_lib/clientReads.js';
import { readSolanaBalances } from '../app/solana/_lib/balances.js';
import {
  boundWalletAddress,
  refreshRpcSession,
  savedWalletAddress,
  sessionRefreshPath,
} from '../app/solana/_lib/rpcSession.js';
import { SOLANA_WALLET_STORAGE_KEY } from '../app/solana/_lib/mobileWallet.js';

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installWindow(saved) {
  const store = new Map();
  if (saved) store.set(SOLANA_WALLET_STORAGE_KEY, saved);
  globalThis.window = {
    localStorage: {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        store.set(key, String(value));
      },
      removeItem(key) {
        store.delete(key);
      },
    },
  };
}

test('session refresh path keeps the connected wallet binding', () => {
  installWindow(`Phantom:${WALLET}`);
  assert.equal(savedWalletAddress(), WALLET);
  assert.equal(boundWalletAddress(WALLET), WALLET);
  assert.equal(sessionRefreshPath(), `/api/solana-rpc?wallet=${encodeURIComponent(WALLET)}`);
  assert.equal(sessionRefreshPath(WALLET), `/api/solana-rpc?wallet=${encodeURIComponent(WALLET)}`);
  installWindow(null);
  assert.equal(savedWalletAddress(), '');
  assert.equal(sessionRefreshPath(), '/api/solana-rpc');
  delete globalThis.window;
});

test('balance reads renew a 403 session with the owner wallet', async () => {
  resetClientReads();
  installWindow(`Phantom:${WALLET}`);
  const previousFetch = globalThis.fetch;
  const calls = [];
  let posts = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method || 'GET' });
    if ((init.method || 'GET') === 'GET') return jsonResponse({ ok: true });
    posts += 1;
    if (posts === 1) return jsonResponse({ error: 'rejected' }, 403);
    return jsonResponse([
      { jsonrpc: '2.0', id: 1, result: { value: 1_000_000 } },
      { jsonrpc: '2.0', id: 2, result: { value: [] } },
      { jsonrpc: '2.0', id: 3, result: { value: [] } },
    ]);
  };
  try {
    const balances = await readSolanaBalances(null, WALLET);
    assert.equal(balances.sol.ok, true);
    assert.equal(balances.sol.raw, 1_000_000n);
    const refresh = calls.find((call) => call.method === 'GET');
    assert.ok(refresh, 'expected a session refresh GET');
    assert.equal(refresh.url, `/api/solana-rpc?wallet=${encodeURIComponent(WALLET)}`);
    assert.equal(calls.filter((call) => call.method === 'POST').length, 2);
  } finally {
    globalThis.fetch = previousFetch;
    resetClientReads();
    delete globalThis.window;
  }
});

test('a wallet-bound refresh issues a session that solana-send can read', async () => {
  process.env.SOLANA_RPC_PROXY_SECRET = 's'.repeat(32);
  delete process.env.VERCEL;
  process.env.VERCEL_ENV = 'development';
  installWindow(`Phantom:${WALLET}`);
  const previousFetch = globalThis.fetch;
  const { GET } = await import('../app/api/solana-rpc/route.js');
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://veriyield.test');
    return GET({
      url: url.href,
      headers: {
        get(name) {
          const key = String(name).toLowerCase();
          if (key === 'host') return 'veriyield.test';
          if (key === 'sec-fetch-site') return 'same-origin';
          return null;
        },
      },
    });
  };
  try {
    const response = await refreshRpcSession(WALLET);
    assert.equal(response.ok, true);
    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.some((cookie) => cookie.includes('Path=/api/solana-send')), true);
    const token = cookies.find((cookie) => cookie.includes('Path=/api/solana-send')).split(';')[0].split('=').slice(1).join('=');
    const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
    assert.equal(payload.wallet, WALLET);

    const unbound = await refreshRpcSession();
    const unboundToken = unbound.headers.getSetCookie()[0].split(';')[0].split('=').slice(1).join('=');
    const unboundPayload = JSON.parse(Buffer.from(unboundToken.split('.')[0], 'base64url').toString('utf8'));
    assert.equal(unboundPayload.wallet, WALLET);
  } finally {
    globalThis.fetch = previousFetch;
    delete globalThis.window;
  }
});

test('renewing without a wallet drops the send binding', async () => {
  process.env.SOLANA_RPC_PROXY_SECRET = 's'.repeat(32);
  delete process.env.VERCEL;
  process.env.VERCEL_ENV = 'development';
  installWindow(null);
  const previousFetch = globalThis.fetch;
  const { GET } = await import('../app/api/solana-rpc/route.js');
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://veriyield.test');
    return GET({
      url: url.href,
      headers: {
        get(name) {
          const key = String(name).toLowerCase();
          if (key === 'host') return 'veriyield.test';
          if (key === 'sec-fetch-site') return 'same-origin';
          return null;
        },
      },
    });
  };
  try {
    const response = await refreshRpcSession();
    const token = response.headers.getSetCookie()[0].split(';')[0].split('=').slice(1).join('=');
    const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
    assert.equal(payload.wallet, undefined);
  } finally {
    globalThis.fetch = previousFetch;
    delete globalThis.window;
  }
});
