'use client';

import { useEffect, useState } from 'react';
import { useSelectedWalletAccount } from '@solana/react';
import { useDisconnect } from '@wallet-standard/react';
import { shortenAddress } from '../_lib/format';
import { findPinnedWallet, pickMainnetAccount, preferredPinKey, SOLANA_WALLET_STORAGE_KEY, suppressWalletReconnect } from '../_lib/mobileWallet';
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
      className="text-sm text-gray-300 hover:text-white disabled:opacity-60"
    >
      {isDisconnecting ? 'Disconnecting…' : 'Disconnect'}
    </button>
  );
}

export function SolanaConnectButton() {
  const [selectedAccount, setSelectedAccount, wallets] = useSelectedWalletAccount();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mounted, setMounted] = useState(false);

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

  async function copyAddress() {
    if (!account?.address) return;
    try {
      await navigator.clipboard.writeText(account.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  if (!account) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="bg-cyan text-navy text-sm px-5 py-2.5 rounded-xl font-semibold shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
        >
          Connect Solana wallet
        </button>
        <SolanaWalletAutoConnect
          wallets={wallets}
          disabled={Boolean(selectedAccount)}
          onConnected={(next) => setSelectedAccount(next)}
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
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-cyan/30 bg-gray-900/90 px-4 py-2">
      <span className="font-mono text-sm text-white" title={account.address}>{shortenAddress(account.address)}</span>
      <button type="button" onClick={copyAddress} className="text-sm text-cyan hover:text-white">
        {copied ? 'Copied' : 'Copy'}
      </button>
      {wallet && canDisconnect ? (
        <DisconnectButton wallet={wallet} onDone={() => setSelectedAccount(undefined)} />
      ) : (
        <button type="button" onClick={() => { suppressWalletReconnect(); setSelectedAccount(undefined); }} className="text-sm text-gray-300 hover:text-white">
          Disconnect
        </button>
      )}
    </div>
  );
}
