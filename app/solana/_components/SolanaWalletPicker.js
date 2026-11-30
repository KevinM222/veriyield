'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useConnect } from '@wallet-standard/react';
import { SOLANA_MAINNET_CHAIN } from '../_lib/tokens';
import {
  SOLANA_WALLET_STORAGE_KEY,
  arrangeWalletRows,
  buildBrowseLink,
  consumeWalletMarker,
  findPinnedWallet,
  isInWalletBrowser,
  isMobileUserAgent,
  pickMainnetAccount,
  preferredPinKey,
} from '../_lib/mobileWallet';
import { connectLegacyInjected } from '../_lib/legacyInjectedWallet';

const WALLET_PROBE_MS = 600;

const undiscoveredRowClass = 'flex w-full items-center justify-between rounded-xl border border-gray-600 bg-gray-800 px-4 py-3 text-sm font-semibold text-cyan hover:bg-gray-700';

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
          const account = pickMainnetAccount(await connect({ chains: [SOLANA_MAINNET_CHAIN] }));
          if (!account?.address) {
            onError('Could not connect. Try again.');
            return;
          }
          onConnected(account);
        } catch {
          onError('Could not connect. Try again.');
        }
      }}
      className="flex w-full items-center gap-3 rounded-xl border border-cyan-500/30 bg-gray-800 px-4 py-3 text-left font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {icon ? (
        // Wallet icons are data URLs or arbitrary https images from the wallet.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={icon} alt="" className="h-6 w-6 rounded-md" />
      ) : <span className="h-6 w-6 rounded-md bg-gray-700" />}
      <span>{isConnecting ? 'Connecting…' : wallet.name}</span>
    </button>
  );
}

function readPreferredPinKey() {
  if (typeof window === 'undefined') return null;
  try {
    return preferredPinKey(window.localStorage.getItem(SOLANA_WALLET_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function SolanaWalletPicker({ wallets, onConnected, onClose }) {
  const [error, setError] = useState('');
  const [probe, setProbe] = useState(0);
  const [missingReady, setMissingReady] = useState(false);
  const isMobile = typeof navigator !== 'undefined' && isMobileUserAgent(navigator.userAgent);
  const inWalletBrowser = isInWalletBrowser(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  const rows = useMemo(
    () => arrangeWalletRows(wallets, {
      isMobile,
      preferredKey: readPreferredPinKey(),
      inWalletBrowser,
      deferMissing: isMobile && !missingReady,
    }),
    [wallets, isMobile, inWalletBrowser, missingReady],
  );
  const showMobileHint = isMobile && !inWalletBrowser;

  useEffect(() => {
    if (!isMobile) return undefined;
    setMissingReady(false);
    const timer = window.setTimeout(() => setMissingReady(true), WALLET_PROBE_MS);
    return () => window.clearTimeout(timer);
  }, [isMobile, probe]);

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
        className="w-full max-w-md rounded-2xl border border-cyan-500/40 bg-gray-900/90 p-6 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 id="solana-wallet-title" className="text-xl font-semibold text-cyan-300">Connect Solana wallet</h2>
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
                  className={undiscoveredRowClass}
                >
                  <span>{row.pin.label}</span>
                  <span>Install {row.pin.label}</span>
                </a>
              );
            }
            if (row.kind === 'pending') {
              const looking = row.status === 'looking';
              return (
                <button
                  key={row.pin.key}
                  type="button"
                  disabled={looking}
                  onClick={async () => {
                    if (looking) return;
                    try {
                      const account = await connectLegacyInjected(row.pin.key);
                      if (!account?.address) {
                        setError('Could not connect. Try again.');
                        setProbe((value) => value + 1);
                        return;
                      }
                      onConnected(account);
                    } catch {
                      setError('Could not connect. Try again.');
                      setProbe((value) => value + 1);
                    }
                  }}
                  className={undiscoveredRowClass}
                >
                  <span>{row.pin.label}</span>
                  <span>{looking ? 'Looking…' : 'Try again'}</span>
                </button>
              );
            }
            if (row.kind === 'browse') {
              const href = typeof window === 'undefined' ? null : buildBrowseLink(row.pin.key, window.location.href);
              if (!href) return null;
              return (
                <a
                  key={row.pin.key}
                  href={href}
                  className={undiscoveredRowClass}
                >
                  <span>{row.pin.label}</span>
                  <span>Open in app</span>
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
        {showMobileHint ? (
          <p className="mt-4 text-xs text-gray-500">On a phone, this page opens inside the wallet app to connect.</p>
        ) : null}
      </div>
    </div>
  );
}

const autoConnectAttempts = new Map();
const appliedAutoConnects = new Set();

function AutoConnectOnce({ marker, wallet, onConnected }) {
  const [, connect] = useConnect(wallet);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  useEffect(() => {
    let active = true;
    let pending = autoConnectAttempts.get(marker);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => connect({ chains: [SOLANA_MAINNET_CHAIN] }))
        .then((accounts) => pickMainnetAccount(accounts))
        .catch(() => null);
      autoConnectAttempts.set(marker, pending);
    }
    pending.then((account) => {
      if (!active || !account?.address || appliedAutoConnects.has(marker)) return;
      appliedAutoConnects.add(marker);
      onConnectedRef.current(account);
    });
    return () => {
      active = false;
    };
  }, [connect, marker]);

  return null;
}

export function SolanaWalletAutoConnect({ wallets, disabled, onConnected }) {
  const [marker, setMarker] = useState(null);

  useEffect(() => {
    setMarker(consumeWalletMarker());
  }, []);

  const wallet = useMemo(
    () => (marker && !disabled ? findPinnedWallet(wallets, marker) : null),
    [disabled, marker, wallets],
  );

  if (!wallet) return null;
  return <AutoConnectOnce marker={marker} wallet={wallet} onConnected={onConnected} />;
}
