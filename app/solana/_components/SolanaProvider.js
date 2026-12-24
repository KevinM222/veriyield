'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createDefaultRpcTransport, createSolanaRpcFromTransport } from '@solana/kit';
import { SelectedWalletAccountContextProvider } from '@solana/react';
import { clientReadKey, coalesceClientRead } from '../_lib/clientReads';
import { installWalletStandardGuard } from '../_lib/guardWalletStandard';
import { registerLegacyInjectedWallets } from '../_lib/legacyInjectedWallet';
import { isSolanaMainnetChain, SOLANA_WALLET_STORAGE_KEY } from '../_lib/mobileWallet';

const SolanaRpcContext = createContext(null);
const SolanaSessionContext = createContext('pending');
const STORAGE_KEY = SOLANA_WALLET_STORAGE_KEY;
const SESSION_REFRESH_MS = 4 * 60 * 1000;

export function useSolanaRpc() {
  return useContext(SolanaRpcContext);
}

export function useSolanaSessionReady() {
  return useContext(SolanaSessionContext) === 'ready';
}

export function useSolanaSessionUnavailable() {
  return useContext(SolanaSessionContext) === 'unavailable';
}

export function walletSupportsMainnet(wallet) {
  return Boolean(
    wallet
    && Array.isArray(wallet.chains)
    && wallet.chains.some((chain) => isSolanaMainnetChain(chain))
    && Array.isArray(wallet.features)
    && wallet.features.includes('standard:connect'),
  );
}

const walletStateSync = {
  getSelectedWallet() {
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  storeSelectedWallet(accountKey) {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, accountKey);
    } catch {
      // The session still works if storage is blocked.
    }
  },
  deleteSelectedWallet() {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // The session still works if storage is blocked.
    }
  },
};

function rpcEndpoint() {
  if (typeof window === 'undefined') return 'http://127.0.0.1/api/solana-rpc';
  return new URL('/api/solana-rpc', window.location.origin).href;
}

function sendRpcCookies() {
  if (typeof window === 'undefined' || window.__veriyieldRpcFetch) return;
  window.__veriyieldRpcFetch = true;
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    if (typeof url === 'string' && url.includes('/api/solana-rpc')) {
      return realFetch(input, { ...init, credentials: 'include' });
    }
    return realFetch(input, init);
  };
}

const SESSION_TIMEOUT_MS = 12_000;

function savedWalletAddress() {
  if (typeof window === 'undefined') return '';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (typeof saved !== 'string') return '';
    const splitAt = saved.indexOf(':');
    return splitAt > 0 ? saved.slice(splitAt + 1) : '';
  } catch {
    return '';
  }
}

async function refreshSessionCookie() {
  const wallet = savedWalletAddress();
  const path = wallet ? `/api/solana-rpc?wallet=${encodeURIComponent(wallet)}` : '/api/solana-rpc';
  const response = await fetch(path, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
  });
  return response;
}

export function SolanaProvider({ children }) {
  installWalletStandardGuard();
  sendRpcCookies();
  const refreshSessionRef = useRef(async () => false);
  const [sessionStatus, setSessionStatus] = useState('pending');
  const rpc = useMemo(() => {
    const transport = createDefaultRpcTransport({ url: rpcEndpoint() });
    return createSolanaRpcFromTransport(async (request) => {
      const payload = request?.payload;
      const key = clientReadKey(['rpc', payload?.method, payload?.params]);
      const send = async () => {
        try {
          return await transport(request);
        } catch (error) {
          if (error?.context?.statusCode !== 403) throw error;
          const refreshed = await refreshSessionRef.current();
          if (!refreshed) throw error;
          return transport(request);
        }
      };
      if (!payload || typeof payload.method !== 'string') return send();
      return coalesceClientRead(key, send);
    });
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const response = await refreshSessionCookie();
      if (!response.ok) {
        setSessionStatus((current) => (current === 'ready' ? current : 'unavailable'));
        return false;
      }
      setSessionStatus('ready');
      return true;
    } catch {
      setSessionStatus((current) => (current === 'ready' ? current : 'unavailable'));
      return false;
    }
  }, []);

  useEffect(() => {
    refreshSessionRef.current = refreshSession;
  }, [refreshSession]);

  useEffect(() => {
    registerLegacyInjectedWallets();
    const timer = window.setInterval(registerLegacyInjectedWallets, 400);
    const stop = window.setTimeout(() => window.clearInterval(timer), 8000);
    function onVisible() {
      if (document.visibilityState === 'visible') registerLegacyInjectedWallets();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stop);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    import('../_lib/registerMwa')
      .then((mod) => {
        if (cancelled) return undefined;
        return mod.registerMobileWalletAdapter();
      })
      .catch(() => {
        // Browse deeplinks and injected wallets still work if MWA cannot register.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    refreshSession();
    const timer = window.setInterval(refreshSession, SESSION_REFRESH_MS);
    function onVisible() {
      if (document.visibilityState === 'visible') refreshSession();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshSession]);

  return (
    <SolanaRpcContext.Provider value={rpc}>
      <SolanaSessionContext.Provider value={sessionStatus}>
        <SelectedWalletAccountContextProvider
          filterWallets={walletSupportsMainnet}
          stateSync={walletStateSync}
        >
          {children}
        </SelectedWalletAccountContextProvider>
      </SolanaSessionContext.Provider>
    </SolanaRpcContext.Provider>
  );
}
