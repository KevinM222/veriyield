'use client';

import { useEffect, useMemo, useState } from 'react';
import { useConnect } from '@wallet-standard/react';
import { SOLANA_MAINNET_CHAIN } from '../_lib/tokens';

const PINNED = [
  {
    key: 'phantom',
    label: 'Phantom',
    installUrl: 'https://phantom.com/download',
    test: (name) => /^phantom\b/i.test(name),
  },
  {
    key: 'solflare',
    label: 'Solflare',
    installUrl: 'https://solflare.com/download',
    test: (name) => /^solflare\b/i.test(name),
  },
];

function safeIcon(icon) {
  if (typeof icon !== 'string') return null;
  if (icon.startsWith('data:image/') || icon.startsWith('https://')) return icon;
  return null;
}

function WalletOption({ wallet, onConnected, onError }) {
  const [isConnecting, connect] = useConnect(wallet);
  const icon = safeIcon(wallet.icon);
  return (
    <button
      type="button"
      disabled={isConnecting}
      onClick={async () => {
        try {
          const accounts = await connect({ chains: [SOLANA_MAINNET_CHAIN] });
          const account = (accounts || []).find((item) => item?.chains?.includes(SOLANA_MAINNET_CHAIN))
            || accounts?.[0];
          if (!account?.address) {
            onError('Could not connect. Try again.');
            return;
          }
          onConnected(account);
        } catch {
          onError('Could not connect. Try again.');
        }
      }}
      className="flex w-full items-center gap-3 rounded-xl border border-cyan/30 bg-gray-800 px-4 py-3 text-left font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {icon ? <img src={icon} alt="" className="h-6 w-6 rounded-md" /> : <span className="h-6 w-6 rounded-md bg-gray-700" />}
      <span>{isConnecting ? 'Connecting…' : wallet.name}</span>
    </button>
  );
}

function arrangeWallets(wallets) {
  const remaining = [...wallets];
  const rows = [];
  for (const pin of PINNED) {
    const index = remaining.findIndex((wallet) => pin.test(wallet.name || ''));
    if (index >= 0) {
      rows.push({ kind: 'wallet', wallet: remaining[index] });
      remaining.splice(index, 1);
    } else {
      rows.push({ kind: 'install', pin });
    }
  }
  remaining.sort((left, right) => String(left.name).localeCompare(String(right.name)));
  for (const wallet of remaining) rows.push({ kind: 'wallet', wallet });
  return rows;
}

export function SolanaWalletPicker({ wallets, onConnected, onClose }) {
  const [error, setError] = useState('');
  const rows = useMemo(() => arrangeWallets(wallets), [wallets]);

  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="solana-wallet-title"
        className="w-full max-w-md rounded-2xl border border-cyan/40 bg-gray-900/95 p-6 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 id="solana-wallet-title" className="text-xl font-semibold text-cyan">Connect Solana wallet</h2>
          <button type="button" onClick={onClose} className="text-sm text-gray-400 hover:text-white">Close</button>
        </div>
        <div className="space-y-3">
          {rows.map((row) => {
            if (row.kind === 'install') {
              return (
                <a
                  key={row.pin.key}
                  href={row.pin.installUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center justify-between rounded-xl border border-gray-600 bg-gray-800 px-4 py-3 text-sm font-semibold text-cyan hover:bg-gray-700"
                >
                  <span>{row.pin.label}</span>
                  <span>Install {row.pin.label}</span>
                </a>
              );
            }
            return (
              <WalletOption
                key={row.wallet.name}
                wallet={row.wallet}
                onConnected={onConnected}
                onError={setError}
              />
            );
          })}
        </div>
        {error ? <p className="mt-4 text-sm text-gray-300">{error}</p> : null}
        <p className="mt-4 text-xs text-gray-500">Wallets that support Solana mainnet are listed. Phantom and Solflare stay at the top.</p>
      </div>
    </div>
  );
}
