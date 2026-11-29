'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { createSolanaRpc } from '@solana/kit';
import { SelectedWalletAccountContextProvider } from '@solana/react';
import { SOLANA_MAINNET_CHAIN } from '../_lib/tokens';

const SolanaRpcContext = createContext(null);
const SolanaSessionContext = createContext(false);
const STORAGE_KEY = 'veriyield.solana.wallet';
const SESSION_REFRESH_MS = 4 * 60 * 1000;

export function useSolanaRpc() {
  return useContext(SolanaRpcContext);
}

export function useSolanaSessionReady() {
  return useContext(SolanaSessionContext);
}

export function walletSupportsMainnet(wallet) {
  return Boolean(
    wallet
    && Array.isArray(wallet.chains)
    && wallet.chains.includes(SOLANA_MAINNET_CHAIN)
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

export function SolanaProvider({ children }) {
  const rpc = useMemo(() => createSolanaRpc(rpcEndpoint()), []);
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    let stopped = false;
    async function refreshSession() {
      try {
        const response = await fetch('/api/solana-rpc', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (!stopped) setSessionReady(response.ok);
      } catch {
        if (!stopped) setSessionReady(false);
      }
    }
    refreshSession();
    const timer = window.setInterval(refreshSession, SESSION_REFRESH_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <SolanaRpcContext.Provider value={rpc}>
      <SolanaSessionContext.Provider value={sessionReady}>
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
