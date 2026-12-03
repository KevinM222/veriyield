'use client';

import { useEffect, useState } from 'react';
import { useSelectedWalletAccount } from '@solana/react';
import { useDisconnect } from '@wallet-standard/react';
import { shortenAddress } from '../_lib/format';
import { findPinnedWallet, pickMainnetAccount, preferredPinKey, SOLANA_WALLET_STORAGE_KEY, suppressWalletReconnect } from '../_lib/mobileWallet';
import { CopyAddressButton } from './CopyAddressButton';
import { SolanaWalletAutoConnect, SolanaWalletPicker } from './SolanaWalletPicker';

function DisconnectButton({ wallet, onDone }) {
  const [isDisconnecting, disconnect] = useDisconnect(wallet);
  return (
    <button
      type="button"
      disabled={isDisconnecting}
      onClick={async () => {
        suppressWalletReconnect();
        onDone();
        try {
          await disconnect();
        } catch {
          // The saved wallet is already cleared. A provider error should not restore it.
        }
      }}
      className="min-h-11 px-3 text-sm text-gray-300 hover:text-white disabled:opacity-60"
    >
      {isDisconnecting ? 'Disconnecting…' : 'Disconnect'}
    </button>
  );
}

export function SolanaConnectButton() {
  const [selectedAccount, setSelectedAccount, wallets] = useSelectedWalletAccount();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [statusText, setStatusText] = useState('');

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted || !selectedAccount) return undefined;
    let saved = null;
    try {
      saved = window.localStorage.getItem(SOLANA_WALLET_STORAGE_KEY);
    } catch {
      saved = null;
    }
    const pin = preferredPinKey(saved);
    const named = pin ? findPinnedWallet(wallets, pin) : null;
    const pool = named?.accounts || [];
    if (pool.some((entry) => entry.address === selectedAccount.address)) return undefined;
    const next = pickMainnetAccount(pool);
    if (next?.address && next.address !== selectedAccount.address) setSelectedAccount(next);
    return undefined;
  }, [mounted, selectedAccount, setSelectedAccount, wallets]);

  const account = mounted ? selectedAccount : undefined;
  const wallet = account
    ? wallets.find((item) => item.accounts?.some((entry) => entry.address === account.address))
    : null;
  const canDisconnect = Boolean(wallet?.features?.includes('standard:disconnect'));

  if (!account) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="min-h-11 bg-cyan text-navy text-sm px-5 py-2.5 rounded-xl font-semibold shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
        >
          Connect Solana wallet
        </button>
        <p className="text-xs text-gray-300" role="status" aria-live="polite">{statusText}</p>
        <SolanaWalletAutoConnect
          wallets={wallets}
          disabled={Boolean(selectedAccount)}
          onConnected={(next) => setSelectedAccount(next)}
          onStatus={setStatusText}
        />
        {open ? (
          <SolanaWalletPicker
            wallets={wallets}
            onClose={() => setOpen(false)}
            onConnected={(next) => {
              setSelectedAccount(next);
              setOpen(false);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <div className="flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-cyan/30 bg-gray-900/90 px-3 py-2">
      <span className="inline-flex items-center rounded-full border border-cyan/40 bg-cyan/10 px-3 py-1 text-xs font-semibold text-cyan">Connected</span>
      <span className="min-w-0 truncate font-mono text-sm text-white" title={account.address}>{shortenAddress(account.address)}</span>
      <CopyAddressButton address={account.address} />
      {wallet && canDisconnect ? (
        <DisconnectButton wallet={wallet} onDone={() => setSelectedAccount(undefined)} />
      ) : (
        <button type="button" onClick={() => { suppressWalletReconnect(); setSelectedAccount(undefined); }} className="min-h-11 px-3 text-sm text-gray-300 hover:text-white">
          Disconnect
        </button>
      )}
    </div>
  );
}
