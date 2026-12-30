'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useConnect } from '@wallet-standard/react';
import { SOLANA_MAINNET_CHAIN } from '../_lib/tokens';
import {
  SOLANA_WALLET_STORAGE_KEY,
  arrangeWalletRows,
  buildBrowseLink,
  consumeWalletMarker,
  findPinnedWallet,
  isInWalletBrowser,
  pickMainnetAccount,
  preferredPinKey,
  readWalletConnectEnv,
  walletReconnectSuppressed,
} from '../_lib/mobileWallet';
import { noWalletMessage, walletOpenMessage, walletReconnectMessage } from '../_lib/connectCopy';
import { connectLegacyInjected } from '../_lib/legacyInjectedWallet';
import {
  isAndroidChromeUserAgent,
  isMwaWallet,
  shouldRegisterMobileWalletAdapter,
  walletPickerLabel,
  walletsForPicker,
} from '../_lib/registerMwa';

const WALLET_PROBE_MS = 600;

const undiscoveredRowClass = 'flex min-h-11 w-full items-center justify-between rounded-xl border border-gray-600 bg-gray-800 px-4 py-3 text-sm font-semibold text-cyan hover:bg-gray-700';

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
      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-cyan/30 bg-gray-800 px-4 py-3 text-left font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {icon ? (
        // Wallet icons are data URLs or arbitrary https images from the wallet.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={icon} alt={wallet.name ? `${wallet.name} icon` : "Wallet icon"} className="h-6 w-6 rounded-md" />
      ) : <span className="h-6 w-6 rounded-md bg-gray-700" />}
      <span>{isConnecting ? 'Connecting…' : walletPickerLabel(wallet)}</span>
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
  const env = readWalletConnectEnv();
  const userAgent = env.userAgent;
  const isMobile = env.isMobile;
  const inWalletBrowser = env.inWalletBrowser;
  const allowMwa = shouldRegisterMobileWalletAdapter();
  const pickerWallets = useMemo(
    () => walletsForPicker(wallets, { allowMwa }),
    [wallets, allowMwa],
  );
  const rows = useMemo(
    () => arrangeWalletRows(pickerWallets, {
      isMobile,
      preferredKey: readPreferredPinKey(),
      inWalletBrowser,
      deferMissing: isMobile && !missingReady,
    }),
    [pickerWallets, isMobile, inWalletBrowser, missingReady],
  );
  const showMobileHint = isMobile && !inWalletBrowser;
  const androidChrome = isAndroidChromeUserAgent(userAgent) && !inWalletBrowser;
  const installedWallet = pickerWallets.some((wallet) => isMwaWallet(wallet));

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

  const dialog = (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/70 px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="solana-wallet-title"
        className="my-4 w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-cyan/40 bg-gray-900/90 p-6 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 id="solana-wallet-title" className="text-xl font-semibold text-cyan">Connect Solana wallet</h2>
          <button type="button" onClick={onClose} className="min-h-11 min-w-11 px-3 text-sm text-gray-400 hover:text-white">Close</button>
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
                    setError('');
                    try {
                      const account = await connectLegacyInjected(row.pin.key);
                      if (!account?.address) {
                        setError('Could not connect. Try again.');
                        return;
                      }
                      onConnected(account);
                    } catch {
                      setError('Could not connect. Try again.');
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
                  target="_self"
                  className={undiscoveredRowClass}
                >
                  <span>{row.pin.label}</span>
                  <span>Open in {row.pin.label}</span>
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
        <p className="mt-4 text-xs text-gray-300">Wallets that support Solana mainnet are listed. Phantom and Solflare stay at the top.</p>
        {showMobileHint ? (
          <p className="mt-4 text-xs text-gray-400">{noWalletMessage({ androidChrome, installedWallet })}</p>
        ) : null}
      </div>
    </div>
  );
  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
}

const autoConnectAttempts = new Map();
const appliedAutoConnects = new Set();

function chooseAccount(accounts, preferredAddress) {
  const list = Array.isArray(accounts) ? accounts : [];
  if (preferredAddress) {
    const match = list.find((item) => item?.address === preferredAddress);
    if (match?.address) return match;
  }
  return pickMainnetAccount(list);
}

function AutoConnectOnce({ attemptKey, wallet, preferredAddress, onConnected, onStatus }) {
  const [, connect] = useConnect(wallet);
  const onConnectedRef = useRef(onConnected);
  const onStatusRef = useRef(onStatus);
  onConnectedRef.current = onConnected;
  onStatusRef.current = onStatus;

  useEffect(() => {
    let active = true;
    let pending = autoConnectAttempts.get(attemptKey);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => connect({ chains: [SOLANA_MAINNET_CHAIN] }))
        .then((accounts) => chooseAccount(accounts, preferredAddress))
        .catch(() => null);
      autoConnectAttempts.set(attemptKey, pending);
    }
    pending.then((account) => {
      if (!active) return;
      if (appliedAutoConnects.has(attemptKey)) {
        onStatusRef.current?.('');
        return;
      }
      if (!account?.address) {
        onStatusRef.current?.('Could not connect. Tap Connect Solana wallet to try again.');
        return;
      }
      appliedAutoConnects.add(attemptKey);
      onStatusRef.current?.('');
      onConnectedRef.current(account);
    });
    return () => {
      active = false;
    };
  }, [attemptKey, connect, preferredAddress]);

  return null;
}

export function SolanaWalletAutoConnect({ wallets, disabled, onConnected, onStatus }) {
  const [target, setTarget] = useState(null);
  const onStatusRef = useRef(onStatus);
  const walletsRef = useRef(wallets);
  onStatusRef.current = onStatus;
  walletsRef.current = wallets;

  useEffect(() => {
    let cancelled = false;
    let walletKey = null;
    const marker = consumeWalletMarker();
    if (marker) {
      walletKey = marker;
      onStatusRef.current?.(walletOpenMessage(marker));
      setTarget({ key: marker, attemptKey: `marker:${marker}`, status: 'Connecting…' });
    } else if (!walletReconnectSuppressed() && isInWalletBrowser(navigator.userAgent)) {
      let saved = null;
      try {
        saved = window.localStorage.getItem(SOLANA_WALLET_STORAGE_KEY);
      } catch {
        saved = null;
      }
      const pin = preferredPinKey(saved);
      const address = typeof saved === 'string' ? saved.slice(saved.indexOf(':') + 1) : '';
      if (pin && address) {
        walletKey = pin;
        onStatusRef.current?.(walletReconnectMessage(pin));
        setTarget({ key: pin, address, attemptKey: `reconnect:${pin}:${address}`, status: 'Reconnecting…' });
      }
    }
    if (!walletKey) return undefined;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (findPinnedWallet(walletsRef.current, walletKey)) return;
      onStatusRef.current?.('Could not connect. Tap Connect Solana wallet to try again.');
    }, 8000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const wallet = useMemo(
    () => (target && !disabled ? findPinnedWallet(wallets, target.key) : null),
    [disabled, target, wallets],
  );

  if (!wallet || !target) return null;
  return (
    <AutoConnectOnce
      attemptKey={target.attemptKey}
      wallet={wallet}
      preferredAddress={target.address}
      onConnected={onConnected}
      onStatus={onStatus}
    />
  );
}
