import { isInWalletBrowser } from './mobileWallet';
import { SOLANA_MAINNET_CHAIN } from './tokens';

// Wallet Standard name registered by @solana-mobile/wallet-standard-mobile.
export const MWA_WALLET_NAME = 'Mobile Wallet Adapter';
export const MWA_REMOTE_WALLET_NAME = 'Remote Mobile Wallet Adapter';
export const MWA_PICKER_LABEL = 'Use Installed Wallet';

const OTHER_ANDROID_BROWSER = /Firefox|FxiOS|OPR\/|Opera|EdgA|EdgiOS|SamsungBrowser|UCBrowser|YaBrowser|DuckDuckGo|Vivaldi|Brave/i;
const ANDROID_WEBVIEW = /; wv\)|\bwv\b/i;

let registrationPromise = null;
let registered = false;

export function isMwaWalletName(name) {
  const text = String(name || '');
  return text === MWA_WALLET_NAME || text === MWA_REMOTE_WALLET_NAME;
}

export function isMwaWallet(wallet) {
  return isMwaWalletName(wallet?.name);
}

export function walletPickerLabel(wallet) {
  if (isMwaWallet(wallet)) return MWA_PICKER_LABEL;
  return String(wallet?.name || '');
}

// Local MWA uses Android Intents and is supported in Chrome. Other Android
// browsers, iOS, desktop, and wallet WebViews stay on the existing picker paths.
export function isAndroidChromeUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!/Android/i.test(ua)) return false;
  if (/iPhone|iPad|iPod/i.test(ua)) return false;
  if (OTHER_ANDROID_BROWSER.test(ua)) return false;
  if (ANDROID_WEBVIEW.test(ua)) return false;
  return /Chrome\/\d+/i.test(ua);
}

export function readMwaBrowserEnv() {
  if (typeof window === 'undefined') {
    return {
      hasWindow: false,
      userAgent: '',
      inWalletBrowser: false,
      isSecureContext: false,
    };
  }
  const userAgent = typeof navigator === 'undefined' ? '' : String(navigator.userAgent || '');
  return {
    hasWindow: true,
    userAgent,
    inWalletBrowser: isInWalletBrowser(
      userAgent,
      typeof window === 'undefined' ? null : window,
    ),
    isSecureContext: Boolean(window.isSecureContext),
  };
}

export function shouldRegisterMobileWalletAdapter(env = readMwaBrowserEnv()) {
  if (!env || !env.hasWindow) return false;
  if (env.inWalletBrowser) return false;
  if (env.isSecureContext === false) return false;
  return isAndroidChromeUserAgent(env.userAgent);
}

export function walletsForPicker(wallets, { allowMwa = false } = {}) {
  const list = Array.isArray(wallets) ? wallets : [];
  if (allowMwa) return list;
  return list.filter((wallet) => !isMwaWallet(wallet));
}

// Identity uses the current origin and a relative icon path. No host is hardcoded.
export function mwaAppIdentity(locationLike) {
  const origin = locationLike && typeof locationLike.origin === 'string' ? locationLike.origin : '';
  return {
    name: 'VeriYield',
    uri: origin,
    icon: 'favicon.ico',
  };
}

async function loadRegisterMwa() {
  const mod = await import('@solana-mobile/wallet-standard-mobile');
  return mod.registerMwa;
}

export async function registerMobileWalletAdapter(options = {}) {
  const env = options.env || readMwaBrowserEnv();
  if (!shouldRegisterMobileWalletAdapter(env)) return false;
  if (registered) return true;
  if (registrationPromise) return registrationPromise;
  registrationPromise = (async () => {
    const registerMwa = options.registerMwa
      || await (options.loadRegisterMwa || loadRegisterMwa)();
    if (typeof registerMwa !== 'function') {
      throw new Error('Mobile Wallet Adapter register function is missing.');
    }
    const locationLike = options.location
      || (typeof window === 'undefined' ? null : window.location);
    registerMwa({
      appIdentity: options.appIdentity || mwaAppIdentity(locationLike),
      chains: [SOLANA_MAINNET_CHAIN],
    });
    registered = true;
    return true;
  })().catch((error) => {
    registrationPromise = null;
    throw error;
  });
  return registrationPromise;
}

export function resetMobileWalletAdapterRegistration() {
  registrationPromise = null;
  registered = false;
}
