import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  arrangeWalletRows,
  buildBrowseLink,
  isInWalletBrowser,
  isMobileUserAgent,
  readWalletConnectEnv,
} from '../app/solana/_lib/mobileWallet.js';
import {
  isAndroidChromeUserAgent,
  shouldRegisterMobileWalletAdapter,
} from '../app/solana/_lib/registerMwa.js';
import {
  PHANTOM_BROWSE_PATH,
  PHANTOM_UL_ORIGIN,
  SOLFLARE_BROWSE_PATH,
  SOLFLARE_UL_ORIGIN,
  isPhantomBrowseUrl,
} from '../app/solana/_lib/walletDeeplinks.js';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const IPAD_MOBILE = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const IPHONE_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const PHANTOM_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Phantom/ios/24.0.0';
const PHANTOM_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36 Phantom/android/24.0.0';
const SOLFLARE_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Solflare/1.12.0';
const BACKPACK_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Backpack/2.0.0';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36';
const DESKTOP_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Safari/537.36';
const DESKTOP_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0';
const DESKTOP_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15';

function envFor(userAgent, extras = {}) {
  return {
    hasWindow: extras.hasWindow ?? true,
    userAgent,
    inWalletBrowser: extras.inWalletBrowser ?? isInWalletBrowser(userAgent, extras.scope ?? null),
    isSecureContext: extras.isSecureContext ?? true,
  };
}

function pickerKinds(userAgent, extras = {}) {
  const maxTouchPoints = extras.maxTouchPoints ?? 0;
  const inWalletBrowser = extras.inWalletBrowser ?? isInWalletBrowser(userAgent, extras.scope ?? null);
  const rows = arrangeWalletRows(extras.wallets || [], {
    isMobile: isMobileUserAgent(userAgent, maxTouchPoints),
    inWalletBrowser,
    deferMissing: false,
  });
  return rows.map((row) => {
    if (row.kind === 'wallet') return row.wallet.name;
    if (row.kind === 'browse') return `Open in ${row.pin.label}`;
    if (row.kind === 'install') return `Install ${row.pin.label}`;
    return `${row.pin.label}:${row.status}`;
  });
}

function decodeBrowseTarget(href, origin, path) {
  const prefix = `${origin}${path}`;
  assert.equal(href.startsWith(prefix), true, href);
  const rest = href.slice(prefix.length);
  const splitAt = rest.indexOf('?ref=');
  assert.equal(splitAt > 0, true, href);
  return {
    pageUrl: decodeURIComponent(rest.slice(0, splitAt)),
    ref: decodeURIComponent(rest.slice(splitAt + 5)),
  };
}

test('mobile detection covers iPhone, iPad desktop-class UA, and desktop browsers', () => {
  assert.equal(isMobileUserAgent(IPHONE_SAFARI, 5), true);
  assert.equal(isMobileUserAgent(IPHONE_CHROME, 5), true);
  assert.equal(isMobileUserAgent(IPAD_MOBILE, 5), true);
  assert.equal(isMobileUserAgent(IPAD_DESKTOP, 5), true);
  assert.equal(isMobileUserAgent(IPHONE_DESKTOP, 5), true);
  assert.equal(isMobileUserAgent(ANDROID_CHROME, 5), true);
  assert.equal(isMobileUserAgent(DESKTOP_CHROME, 0), false);
  assert.equal(isMobileUserAgent(DESKTOP_FIREFOX, 0), false);
  assert.equal(isMobileUserAgent(DESKTOP_SAFARI, 0), false);
  assert.equal(isMobileUserAgent(IPAD_DESKTOP, 0), false);
  assert.equal(isMobileUserAgent('', 5), false);
});

test('wallet in-app browsers are detected from UA hints and injected providers', () => {
  assert.equal(isInWalletBrowser(PHANTOM_IOS, null), true);
  assert.equal(isInWalletBrowser(PHANTOM_ANDROID, null), true);
  assert.equal(isInWalletBrowser(SOLFLARE_IOS, null), true);
  assert.equal(isInWalletBrowser(BACKPACK_IOS, null), true);
  assert.equal(isInWalletBrowser(IPHONE_SAFARI, null), false);
  assert.equal(isInWalletBrowser(IPHONE_CHROME, null), false);
  assert.equal(isInWalletBrowser(ANDROID_CHROME, null), false);
  assert.equal(isInWalletBrowser(DESKTOP_CHROME, null), false);
  assert.equal(isInWalletBrowser(IPHONE_SAFARI, { phantom: { solana: {} } }), true);
  assert.equal(isInWalletBrowser(IPHONE_SAFARI, { solflare: {} }), true);
  assert.equal(isInWalletBrowser(IPHONE_SAFARI, { backpack: {} }), true);
  assert.equal(isInWalletBrowser(DESKTOP_CHROME, { solana: { isPhantom: true } }), true);
  assert.equal(isInWalletBrowser(DESKTOP_CHROME, { solana: { isSolflare: true } }), true);
  assert.equal(isInWalletBrowser(DESKTOP_CHROME, { solana: { isBackpack: true } }), true);
});

test('readWalletConnectEnv stays empty without a window', () => {
  const env = readWalletConnectEnv();
  assert.equal(typeof window, 'undefined');
  assert.equal(env.userAgent, '');
  assert.equal(env.isMobile, false);
  assert.equal(env.inWalletBrowser, false);
});

test('iOS mobile browsers offer browse links and never install or MWA as the first action', () => {
  for (const ua of [IPHONE_SAFARI, IPHONE_CHROME, IPAD_MOBILE]) {
    assert.deepEqual(pickerKinds(ua, { maxTouchPoints: 5 }), [
      'Open in Phantom',
      'Open in Solflare',
    ], ua);
    assert.equal(shouldRegisterMobileWalletAdapter(envFor(ua)), false, ua);
  }
  assert.deepEqual(pickerKinds(IPAD_DESKTOP, { maxTouchPoints: 5 }), [
    'Open in Phantom',
    'Open in Solflare',
  ]);
  assert.deepEqual(pickerKinds(IPHONE_DESKTOP, { maxTouchPoints: 5 }), [
    'Open in Phantom',
    'Open in Solflare',
  ]);
});

test('wallet in-app browsers connect injected wallets and do not deep-link again', () => {
  assert.deepEqual(pickerKinds(PHANTOM_IOS, {
    maxTouchPoints: 5,
    wallets: [{ name: 'Phantom' }],
  }), ['Phantom', 'Solflare:unavailable']);
  assert.deepEqual(pickerKinds(SOLFLARE_IOS, {
    maxTouchPoints: 5,
    wallets: [{ name: 'Solflare' }],
  }), ['Phantom:unavailable', 'Solflare']);
  assert.deepEqual(pickerKinds(BACKPACK_IOS, {
    maxTouchPoints: 5,
    wallets: [{ name: 'Backpack' }],
  }), ['Phantom:unavailable', 'Solflare:unavailable', 'Backpack']);
  assert.equal(pickerKinds(PHANTOM_IOS, { maxTouchPoints: 5 }).includes('Open in Phantom'), false);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(PHANTOM_ANDROID)), false);
});

test('Android Chrome keeps MWA registration and browse links as a secondary path', () => {
  assert.equal(isAndroidChromeUserAgent(ANDROID_CHROME), true);
  assert.equal(shouldRegisterMobileWalletAdapter(envFor(ANDROID_CHROME)), true);
  const rows = arrangeWalletRows([
    { name: 'Mobile Wallet Adapter' },
  ], {
    isMobile: isMobileUserAgent(ANDROID_CHROME, 5),
    inWalletBrowser: false,
    deferMissing: false,
  });
  assert.deepEqual(rows.map((row) => row.kind), ['browse', 'browse', 'wallet']);
  assert.equal(rows[2].wallet.name, 'Mobile Wallet Adapter');
});

test('desktop browsers keep install links and do not register MWA', () => {
  for (const ua of [DESKTOP_CHROME, DESKTOP_FIREFOX, DESKTOP_SAFARI]) {
    assert.deepEqual(pickerKinds(ua, { maxTouchPoints: 0 }), [
      'Install Phantom',
      'Install Solflare',
    ], ua);
    assert.equal(shouldRegisterMobileWalletAdapter(envFor(ua)), false, ua);
  }
});

test('browse links round-trip the current page including path, query, and hash', () => {
  const page = 'https://app.example.test/solana/positions?tab=lend&x=1#row';
  const phantom = buildBrowseLink('phantom', page);
  const solflare = buildBrowseLink('solflare', page);
  const phantomTarget = decodeBrowseTarget(phantom, PHANTOM_UL_ORIGIN, PHANTOM_BROWSE_PATH);
  const solflareTarget = decodeBrowseTarget(solflare, SOLFLARE_UL_ORIGIN, SOLFLARE_BROWSE_PATH);
  assert.equal(phantomTarget.pageUrl, 'https://app.example.test/solana/positions?tab=lend&x=1&wallet=phantom#row');
  assert.equal(solflareTarget.pageUrl, 'https://app.example.test/solana/positions?tab=lend&x=1&wallet=solflare#row');
  assert.equal(phantomTarget.ref, 'https://app.example.test/solana/positions?tab=lend&x=1#row');
  assert.equal(solflareTarget.ref, 'https://app.example.test/solana/positions?tab=lend&x=1#row');
  assert.equal(phantom.includes('wallet%3Dphantom') || phantom.includes(encodeURIComponent('wallet=phantom')), true);

  const local = buildBrowseLink('phantom', 'http://localhost:3000/solana');
  const localTarget = decodeBrowseTarget(local, PHANTOM_UL_ORIGIN, PHANTOM_BROWSE_PATH);
  assert.equal(localTarget.pageUrl, 'http://localhost:3000/solana?wallet=phantom');
  assert.equal(localTarget.ref, 'http://localhost:3000/solana');
});

test('browse URL encoding survives reserved characters in the current page', () => {
  const page = 'https://preview.example.test/solana?next=/solana?foo=1&bar=2#frag';
  const href = buildBrowseLink('phantom', page);
  const decoded = decodeBrowseTarget(href, PHANTOM_UL_ORIGIN, PHANTOM_BROWSE_PATH);
  const roundTrip = new URL(decoded.pageUrl);
  assert.equal(roundTrip.origin, 'https://preview.example.test');
  assert.equal(roundTrip.pathname, '/solana');
  assert.equal(roundTrip.searchParams.get('wallet'), 'phantom');
  assert.equal(decoded.ref, 'https://preview.example.test/solana?next=/solana?foo=1&bar=2#frag');
});

test('browse links reject non-http pages and foreign origins', () => {
  assert.equal(buildBrowseLink('phantom', 'javascript:alert(1)'), null);
  assert.equal(buildBrowseLink('phantom', 'data:text/html,hi'), null);
  assert.equal(buildBrowseLink('solflare', 'ftp://app.example.test/solana'), null);
  const previous = globalThis.window;
  globalThis.window = { location: { origin: 'https://app.example.test' } };
  try {
    assert.equal(buildBrowseLink('phantom', 'https://evil.example/solana'), null);
    const href = buildBrowseLink('phantom', 'https://app.example.test/solana');
    assert.equal(isPhantomBrowseUrl(href), true);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test('Phantom browse links stay on the universal-link path and never the download page', () => {
  const href = buildBrowseLink('phantom', 'https://app.example.test/solana');
  assert.equal(isPhantomBrowseUrl(href), true);
  assert.equal(href.includes('/download'), false);
  assert.equal(isPhantomBrowseUrl('https://phantom.com/download'), false);
  const rows = arrangeWalletRows([], { isMobile: true, inWalletBrowser: false, deferMissing: false });
  assert.deepEqual(rows.map((row) => row.kind), ['browse', 'browse']);
});

test('wallet deeplink hosts live only in the constants module', () => {
  const files = [
    'app/solana/_lib/mobileWallet.js',
    'app/solana/_lib/registerMwa.js',
    'app/solana/_components/SolanaWalletPicker.js',
    'app/solana/_components/SolanaConnectButton.js',
    'app/solana/_components/SolanaProvider.js',
  ];
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.equal(source.includes('https://phantom.com'), false, file);
    assert.equal(source.includes('https://solflare.com'), false, file);
    assert.equal(source.includes('https://backpack.app'), false, file);
    assert.equal(source.includes('apps.apple.com'), false, file);
  }
  const constants = readFileSync(new URL('../app/solana/_lib/walletDeeplinks.js', import.meta.url), 'utf8');
  assert.match(constants, /docs\.phantom\.com\/phantom-deeplinks\/other-methods\/browse/);
  assert.match(constants, /docs\.solflare\.com\/solflare\/technical\/deeplinks\/other-methods\/browse/);
});
