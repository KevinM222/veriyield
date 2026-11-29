'use client';

import { createContext, useContext, useMemo } from 'react';
import { createSolanaRpc } from '@solana/kit';
import { SelectedWalletAccountContextProvider } from '@solana/react';
import { SOLANA_MAINNET_CHAIN } from '../_lib/tokens';

const SolanaRpcContext = createContext(null);
const STORAGE_KEY = 'veriyield.solana.wallet';

export function useSolanaRpc() {
  return useContext(SolanaRpcContext);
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
  return (
    <SolanaRpcContext.Provider value={rpc}>
      <SelectedWalletAccountContextProvider
        filterWallets={walletSupportsMainnet}
        stateSync={walletStateSync}
      >
        {children}
      </SelectedWalletAccountContextProvider>
    </SolanaRpcContext.Provider>
  );
}
