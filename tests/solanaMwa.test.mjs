import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { arrangeWalletRows, isMobileUserAgent } from '../app/solana/_lib/mobileWallet.js';
import { noWalletMessage } from '../app/solana/_lib/connectCopy.js';
import {
  MWA_PICKER_LABEL,
  MWA_WALLET_NAME,
  isAndroidChromeUserAgent,
  mwaAppIdentity,
  registerMobileWalletAdapter,
  resetMobileWalletAdapterRegistration,
  shouldRegisterMobileWalletAdapter,
  walletPickerLabel,
  walletsForPicker,
} from '../app/solana/_lib/registerMwa.js';
import {
  clearRecordedWalletCapabilities,
  detectWalletCapabilities,
  recordConnectedWalletCapabilities,
  recordWalletCapabilities,
  recordedWalletCapabilities,
} from '../app/solana/_lib/walletCapabilities.js';
import { SOLANA_MAINNET_CHAIN } from '../app/solana/_lib/tokens.js';

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36';
const ANDROID_FIREFOX = 'Mozilla/5.0 (Android 14; Mobile; rv:121.0) Gecko/121.0 Firefox/121.0';
const ANDROID_SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.5790.166 Mobile Safari/537.36';
const ANDROID_WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.144 Mobile Safari/537.36';
const IOS_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IOS_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const DESKTOP_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Safari/537.36';
const PHANTOM_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36 Phantom/24.0';

function envFor(userAgent, extras = {}) {
  return {
    hasWindow: extras.hasWindow ?? true,
    userAgent,
    inWalletBrowser: extras.inWalletBrowser ?? /Phantom|Solflare/i.test(userAgent),
    isSecureContext: extras.isSecureContext ?? true,
  };
}

function createRegistry() {
  const wallets = [];
  return {
    wallets,
    get() {
      return wallets.slice();
    },
    register(...next) {
      wallets.push(...next);
      return () => {
        for (const wallet of next) {
          const index = wallets.indexOf(wallet);
          if (index >= 0) wallets.splice(index, 1);
        }
      };
    },
  };
}

function throwingSign(name) {
  return async () => {
    throw new Error(`${name} must not be called`);
  };
}

function mockMwaWallet(registry, config) {
  const wallet = {
    version: '1.0.0',
    name: MWA_WALLET_NAME,
    icon: '',
    chains: config.chains,
    accounts: [],
    features: {
      'standard:connect': {
        version: '1.0.0',
        connect: async () => ({ accounts: [] }),
      },
      'solana:signMessage': {
        version: '1.0.0',
        signMessage: throwingSign('signMessage'),
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        signTransaction: throwingSign('signTransaction'),
      },
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        signAndSendTransaction: throwingSign('signAndSendTransaction'),
      },
    },
  };
  registry.register(wallet);
  return wallet;
}

function pickerListing(wallets, env) {
  const allowMwa = shouldRegisterMobileWalletAdapter(env);
  const rows = arrangeWalletRows(walletsForPicker(wallets, { allowMwa }), {
    isMobile: isMobileUserAgent(env.userAgent, env.maxTouchPoints || 0),
    inWalletBrowser: env.inWalletBrowser,
    deferMissing: false,
  });
  return rows.map((row) => {
    if (row.kind === 'wallet') return walletPickerLabel(row.wallet);
    if (row.kind === 'browse') return `Open in ${row.pin.label}`;
    if (row.kind === 'install') return `Install ${row.pin.label}`;
    return `${row.pin.label}:${row.status}`;
  });
}

test.beforeEach(() => {
  resetMobileWalletAdapterRegistration();
  clearRecordedWalletCapabilities();
});

test('Android Chrome is the only mobile browser that should register MWA', () => {
  assert.equal(isAndroidChromeUserAgent(ANDROID_CHROME), true);
  assert.equal(isAndroidChromeUserAgent(ANDROID_FIREFOX), false);
  assert.equal(isAndroidChromeUserAgent(ANDROID_SAMSUNG), false);
  assert.equal(isAndroidChromeUserAgent(ANDROID_WEBVIEW), false);
  assert.equal(isAndroidChromeUserAgent(IOS_SAFARI), false);
  assert.equal(isAndroidChromeUserAgent(IOS_CHROME), false);
  assert.equal(isAndroidChromeUserAgent(DESKTOP_CHROME), false);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(ANDROID_CHROME)), true);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(IOS_SAFARI)), false);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(DESKTOP_CHROME)), false);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(PHANTOM_ANDROID)), false);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(ANDROID_CHROME, { inWalletBrowser: true })), false);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(ANDROID_CHROME, { hasWindow: false })), false);
});

test('MWA registers once on Android Chrome against a mocked Wallet Standard registry', async () => {
  const registry = createRegistry();
  const calls = [];
  const registerMwa = (config) => {
    calls.push(config);
    mockMwaWallet(registry, config);
  };
  const first = await registerMobileWalletAdapter({
    env: envFor(ANDROID_CHROME),
    registerMwa,
    location: { origin: 'app-origin' },
  });
  const second = await registerMobileWalletAdapter({
    env: envFor(ANDROID_CHROME),
    registerMwa,
    location: { origin: 'app-origin' },
  });
  assert.equal(first, true);
  assert.equal(second, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].chains, [SOLANA_MAINNET_CHAIN]);
  assert.equal(calls[0].appIdentity.name, 'VeriYield');
  assert.equal(calls[0].appIdentity.uri, 'app-origin');
  assert.equal(calls[0].appIdentity.icon, 'favicon.ico');
  assert.equal(registry.get().length, 1);
  assert.equal(registry.get()[0].name, MWA_WALLET_NAME);
});

test('MWA is skipped on iOS, desktop, in-app browsers, and the server', async () => {
  const skipped = [
    envFor(IOS_SAFARI),
    envFor(IOS_CHROME),
    envFor(DESKTOP_CHROME),
    envFor(ANDROID_FIREFOX),
    envFor(PHANTOM_ANDROID),
    envFor(ANDROID_CHROME, { inWalletBrowser: true }),
    envFor(ANDROID_CHROME, { hasWindow: false }),
    { hasWindow: false, userAgent: '', inWalletBrowser: false, isSecureContext: false },
  ];
  for (const env of skipped) {
    resetMobileWalletAdapterRegistration();
    let loaded = 0;
    const registered = await registerMobileWalletAdapter({
      env,
      loadRegisterMwa: async () => {
        loaded += 1;
        return () => {
          throw new Error('registerMwa must not run');
        };
      },
    });
    assert.equal(registered, false, env.userAgent || 'server');
    assert.equal(loaded, 0, env.userAgent || 'server');
  }
  let serverLoaded = 0;
  const serverResult = await registerMobileWalletAdapter({
    loadRegisterMwa: async () => {
      serverLoaded += 1;
      return () => {};
    },
  });
  assert.equal(serverResult, false);
  assert.equal(serverLoaded, 0);
});

test('overlapping register calls still register MWA once', async () => {
  const registry = createRegistry();
  let calls = 0;
  const registerMwa = (config) => {
    calls += 1;
    mockMwaWallet(registry, config);
  };
  const env = envFor(ANDROID_CHROME);
  const [left, right] = await Promise.all([
    registerMobileWalletAdapter({ env, registerMwa, location: { origin: '' } }),
    registerMobileWalletAdapter({ env, registerMwa, location: { origin: '' } }),
  ]);
  assert.equal(left, true);
  assert.equal(right, true);
  assert.equal(calls, 1);
  assert.equal(registry.get().length, 1);
});

test('the picker lists Use Installed Wallet after pinned wallets on Android Chrome', () => {
  const mwa = { name: MWA_WALLET_NAME };
  const backpack = { name: 'Backpack' };
  const android = pickerListing([mwa, backpack], envFor(ANDROID_CHROME));
  assert.deepEqual(android, [
    'Open in Phantom',
    'Open in Solflare',
    'Backpack',
    MWA_PICKER_LABEL,
  ]);
  const desktop = pickerListing([mwa, backpack], envFor(DESKTOP_CHROME));
  assert.deepEqual(desktop, [
    'Install Phantom',
    'Install Solflare',
    'Backpack',
  ]);
  const ios = pickerListing([backpack], envFor(IOS_SAFARI));
  assert.deepEqual(ios, [
    'Open in Phantom',
    'Open in Solflare',
    'Backpack',
  ]);
  const inApp = pickerListing([{ name: 'Phantom' }, mwa], envFor(PHANTOM_ANDROID));
  assert.equal(inApp[0], 'Phantom');
  assert.equal(inApp.includes(MWA_PICKER_LABEL), false);
});

test('pinned wallets stay ahead of other registered wallets', () => {
  const rows = arrangeWalletRows([
    { name: 'Backpack' },
    { name: 'Phantom' },
    { name: MWA_WALLET_NAME },
    { name: 'Solflare' },
  ]);
  assert.deepEqual(rows.map((row) => row.wallet.name), [
    'Phantom',
    'Solflare',
    'Backpack',
    MWA_WALLET_NAME,
  ]);
});

test('capability detection records advertised sign features and never calls them', () => {
  const wallet = {
    name: 'Mock Wallet',
    accounts: [{ address: 'Mock1111111111111111111111111111111111111' }],
    features: {
      'standard:connect': { version: '1.0.0', connect: throwingSign('connect') },
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        signAndSendTransaction: throwingSign('signAndSendTransaction'),
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: [0],
        signTransaction: throwingSign('signTransaction'),
      },
      'solana:signMessage': {
        version: '1.1.0',
        signMessage: throwingSign('signMessage'),
      },
    },
  };
  const detected = detectWalletCapabilities(wallet);
  assert.equal(detected.signAndSendTransaction, true);
  assert.equal(detected.signTransaction, true);
  assert.equal(detected.signMessage, true);
  assert.equal(detected.signAndSendTransactionVersion, '1.0.0');
  assert.equal(detected.signTransactionVersion, '1.0.0');
  assert.equal(detected.signMessageVersion, '1.1.0');
  assert.deepEqual(detected.signAndSendTransactionVersions, ['legacy', 0]);
  assert.deepEqual(detected.signTransactionVersions, [0]);

  const uiWallet = {
    name: 'UI Wallet',
    accounts: [{ address: 'Ui111111111111111111111111111111111111111' }],
    features: ['standard:connect', 'solana:signMessage'],
  };
  const uiDetected = detectWalletCapabilities(uiWallet);
  assert.equal(uiDetected.signMessage, true);
  assert.equal(uiDetected.signTransaction, false);
  assert.equal(uiDetected.signAndSendTransaction, false);

  const legacy = {
    name: 'Phantom',
    accounts: [{ address: 'Legacy1111111111111111111111111111111111' }],
    features: {
      'standard:connect': { version: '1.0.0', connect: throwingSign('connect') },
    },
  };
  const recorded = recordConnectedWalletCapabilities([wallet, uiWallet, legacy, { name: 'Idle', accounts: [] }]);
  assert.equal(recorded.length, 3);
  assert.equal(recordedWalletCapabilities('Mock Wallet').signAndSendTransaction, true);
  assert.equal(recordedWalletCapabilities('UI Wallet').signMessage, true);
  assert.equal(recordedWalletCapabilities('Phantom').signTransaction, false);
  assert.equal(recordWalletCapabilities(wallet).signMessage, true);
});

test('MWA identity stays on the current origin and a relative icon path', () => {
  const identity = mwaAppIdentity({ origin: 'app-origin' });
  assert.deepEqual(identity, {
    name: 'VeriYield',
    uri: 'app-origin',
    icon: 'favicon.ico',
  });
  const source = readFileSync(new URL('../app/solana/_lib/registerMwa.js', import.meta.url), 'utf8');
  assert.equal(source.includes("from '@solana-mobile/wallet-standard-mobile'"), false);
  assert.match(source, /import\('@solana-mobile\/wallet-standard-mobile'\)/);
  const provider = readFileSync(new URL('../app/solana/_components/SolanaProvider.js', import.meta.url), 'utf8');
  assert.equal(provider.includes('@solana-mobile/wallet-standard-mobile'), false);
  assert.match(provider, /import\('\.\.\/_lib\/registerMwa'\)/);
});

test('Android Chrome empty-wallet copy mentions an installed wallet', () => {
  assert.match(noWalletMessage(), /Phantom or Solflare/);
  assert.match(noWalletMessage({ androidChrome: true }), /installed wallet/);
  assert.equal(
    noWalletMessage({ androidChrome: true, installedWallet: true }),
    'To connect, tap Use Installed Wallet, or open this page in Phantom or Solflare.',
  );
  assert.equal(noWalletMessage({ androidChrome: true, installedWallet: true }).includes('No wallet was found'), false);
});
