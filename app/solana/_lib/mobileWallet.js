import { SOLANA_MAINNET_CHAIN } from './tokens';
import {
  PHANTOM_INSTALL_URL,
  SOLFLARE_INSTALL_URL,
  phantomBrowseUrl,
  solflareBrowseUrl,
} from './walletDeeplinks';

// Selected-account key written by SolanaProvider. Value shape is `WalletName:address`
// (see getUiWalletAccountStorageKey). Only the wallet name is read here.
export const SOLANA_WALLET_STORAGE_KEY = 'veriyield.solana.wallet';

export const WALLET_MARKER_PARAM = 'wallet';

const PINNED_WALLETS = [
  {
    key: 'phantom',
    label: 'Phantom',
    installUrl: PHANTOM_INSTALL_URL,
    test: (name) => /^phantom\b/i.test(name),
    browseUrl: phantomBrowseUrl,
  },
  {
    key: 'solflare',
    label: 'Solflare',
    installUrl: SOLFLARE_INSTALL_URL,
    test: (name) => /^solflare\b/i.test(name),
    browseUrl: solflareBrowseUrl,
  },
];

const WALLET_BROWSER_UA = /Phantom|Solflare|Backpack/i;

// iPadOS 13+ Safari and iPhone "Request Desktop Website" present as Macintosh.
// A Mac reports maxTouchPoints 0; those iOS browsers report more than one.
export function isMobileUserAgent(userAgent, maxTouchPoints = 0) {
  const ua = String(userAgent || '');
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && Number(maxTouchPoints) > 1;
}

function injectedWalletPresent(scope) {
  if (!scope) return false;
  try {
    if (scope.phantom?.solana?.isPhantom || scope.phantom?.solana || scope.solflare || scope.backpack) return true;
    const legacy = scope.solana;
    if (legacy && (legacy.isPhantom || legacy.isSolflare || legacy.isBackpack)) return true;
  } catch {
    return true;
  }
  return false;
}

export function isInWalletBrowser(userAgent, scope) {
  if (WALLET_BROWSER_UA.test(String(userAgent || ''))) return true;
  const target = scope !== undefined
    ? scope
    : (typeof window === 'undefined' ? null : window);
  return injectedWalletPresent(target);
}

export function readWalletConnectEnv() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      userAgent: '',
      maxTouchPoints: 0,
      isMobile: false,
      inWalletBrowser: false,
    };
  }
  const userAgent = String(navigator.userAgent || '');
  const maxTouchPoints = Number(navigator.maxTouchPoints || 0);
  return {
    userAgent,
    maxTouchPoints,
    isMobile: isMobileUserAgent(userAgent, maxTouchPoints),
    inWalletBrowser: isInWalletBrowser(userAgent, window),
  };
}

export function isSolanaMainnetChain(chain) {
  const text = String(chain || '');
  return text === SOLANA_MAINNET_CHAIN || /^solana:mainnet\b/i.test(text);
}

export function pickMainnetAccount(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  return list.find((item) => item?.chains?.some((chain) => isSolanaMainnetChain(chain))) || list[0] || null;
}

export function walletMarkerFromUrl(href) {
  try {
    const value = new URL(href).searchParams.get(WALLET_MARKER_PARAM);
    if (PINNED_WALLETS.some((pin) => pin.key === value)) return value;
  } catch {
    return null;
  }
  return null;
}

export function hrefWithoutWalletMarker(href) {
  const url = new URL(href);
  url.searchParams.delete(WALLET_MARKER_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function buildBrowseLink(walletKey, pageHref) {
  const pin = PINNED_WALLETS.find((item) => item.key === walletKey);
  if (!pin) return null;
  let current;
  try {
    current = new URL(pageHref);
  } catch {
    return null;
  }
  if (current.protocol !== 'http:' && current.protocol !== 'https:') return null;
  // The wallet returns to this origin. A foreign page URL must not become the browse target.
  if (typeof window !== 'undefined' && window.location?.origin && current.origin !== window.location.origin) {
    return null;
  }
  const target = new URL(current.href);
  target.searchParams.set(WALLET_MARKER_PARAM, walletKey);
  // ref is the page the wallet should return to, including the path.
  return pin.browseUrl(target.href, `${current.origin}${current.pathname}${current.search}${current.hash}`);
}

export function findPinnedWallet(wallets, walletKey) {
  const pin = PINNED_WALLETS.find((item) => item.key === walletKey);
  if (!pin) return null;
  return (wallets || []).find((wallet) => pin.test(wallet.name || '')) || null;
}

export function preferredPinKey(storageKey) {
  if (typeof storageKey !== 'string') return null;
  const splitAt = storageKey.indexOf(':');
  if (splitAt <= 0) return null;
  const name = storageKey.slice(0, splitAt);
  const pin = PINNED_WALLETS.find((item) => item.test(name));
  return pin ? pin.key : null;
}

function savedAddress(savedKey) {
  if (typeof savedKey !== 'string') return '';
  const splitAt = savedKey.indexOf(':');
  if (splitAt < 0) return '';
  return savedKey.slice(splitAt + 1);
}

function accountStorageKey(wallet, account) {
  const name = String(wallet?.name || '').replace(/:/g, '_');
  if (!name || !account?.address) return '';
  return `${name}:${account.address}`;
}

// Keep a saved account only when it is one of the connected wallet's current
// accounts. A stale address falls back to that wallet's first account.
export function restoreWalletAccount({ selectedAddress, savedKey, wallets } = {}) {
  const list = Array.isArray(wallets) ? wallets : [];
  const saved = savedAddress(savedKey);
  const connected = list.find((wallet) => (
    (wallet?.accounts || []).some((account) => account?.address === selectedAddress)
  ));
  if (connected) {
    const accounts = connected.accounts || [];
    if (saved && accounts.some((account) => account?.address === saved)) {
      return { account: null, storage: null };
    }
    const current = accounts.find((account) => account?.address === selectedAddress) || accounts[0] || null;
    if (!current?.address) return { account: null, storage: '' };
    return {
      account: current.address === selectedAddress ? null : current,
      storage: accountStorageKey(connected, current),
    };
  }
  const named = findPinnedWallet(list, preferredPinKey(savedKey));
  const accounts = named?.accounts || [];
  if (saved && accounts.some((account) => account?.address === saved)) {
    return {
      account: accounts.find((account) => account.address === saved) || null,
      storage: null,
    };
  }
  const first = accounts[0] || null;
  if (!first?.address) return { account: null, storage: savedKey ? '' : null };
  return { account: first, storage: accountStorageKey(named, first) };
}

export function arrangeWalletRows(wallets, {
  isMobile = false,
  preferredKey = null,
  inWalletBrowser = false,
  deferMissing = false,
} = {}) {
  const remaining = [...(wallets || [])];
  const pins = [...PINNED_WALLETS];
  if (preferredKey) {
    pins.sort((left, right) => {
      if (left.key === preferredKey) return -1;
      if (right.key === preferredKey) return 1;
      return 0;
    });
  }
  const rows = [];
  for (const pin of pins) {
    const index = remaining.findIndex((wallet) => pin.test(wallet.name || ''));
    if (index >= 0) {
      rows.push({ kind: 'wallet', wallet: remaining[index] });
      remaining.splice(index, 1);
    } else if (isMobile && (inWalletBrowser || deferMissing)) {
      rows.push({
        kind: 'pending',
        pin,
        status: inWalletBrowser && !deferMissing ? 'unavailable' : 'looking',
      });
    } else if (isMobile) {
      rows.push({ kind: 'browse', pin });
    } else {
      rows.push({ kind: 'install', pin });
    }
  }
  remaining.sort((left, right) => String(left.name).localeCompare(String(right.name)));
  for (const wallet of remaining) rows.push({ kind: 'wallet', wallet });
  return rows;
}

// A disconnect in this page load must not be undone by the in-app reconnect.
let reconnectSuppressed = false;

export function suppressWalletReconnect() {
  reconnectSuppressed = true;
}

export function walletReconnectSuppressed() {
  return reconnectSuppressed;
}

// Survives React strict-mode remounts so a deep link prompts once per page load.
let consumedMarker;

export function consumeWalletMarker() {
  if (typeof window === 'undefined') return null;
  if (consumedMarker !== undefined) return consumedMarker;
  const marker = walletMarkerFromUrl(window.location.href);
  consumedMarker = marker;
  if (!marker) return null;
  try {
    const next = hrefWithoutWalletMarker(window.location.href);
    window.history.replaceState(window.history.state, '', next);
  } catch {
    // Some in-app browsers reject replaceState. The marker still only connects once.
  }
  return marker;
}
