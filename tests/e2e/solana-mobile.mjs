/**
 * Solana wallet-picker checks with mobile user agents.
 * Uses the same production server as the smoke suite.
 */
import { after, before, test } from 'node:test';
import puppeteer from 'puppeteer-core';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';
const ADDRESS = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36';
const PHANTOM_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Phantom/ios/24.0.0';
const DESKTOP_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Safari/537.36';

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return '/usr/bin/google-chrome';
}

let browser;

before(async () => {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
});

after(async () => {
  if (browser) await browser.close();
});

function decodeBrowseTarget(href) {
  const marker = '/browse/';
  const at = href.indexOf(marker);
  const refAt = href.indexOf('?ref=');
  if (at < 0 || refAt < 0) throw new Error(`browse path missing in ${href}`);
  return {
    pageUrl: decodeURIComponent(href.slice(at + marker.length, refAt)),
    ref: decodeURIComponent(href.slice(refAt + 5)),
  };
}

function connectButtonReady() {
  const button = [...document.querySelectorAll('button')].find((node) => (
    node.textContent.trim() === 'Connect Solana wallet'
  ));
  return Boolean(button && Object.keys(button).some((key) => key.startsWith('__reactProps')));
}

async function openSolana({ userAgent, touchPoints = 5, injectPhantom = false, width = 390, height = 844 }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.setUserAgent(userAgent);
  await page.setViewport({ width, height, isMobile: touchPoints > 1, hasTouch: touchPoints > 1 });
  await page.evaluateOnNewDocument((points, inject, address) => {
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => points });
    if (!inject) return;
    const bytes = new Uint8Array(32);
    bytes[0] = 7;
    const publicKey = {
      toBase58: () => address,
      toBytes: () => bytes,
      toString: () => address,
    };
    window.phantom = {
      solana: {
        isPhantom: true,
        publicKey,
        connect: async () => ({ publicKey }),
        disconnect: async () => {},
      },
    };
  }, touchPoints, injectPhantom, ADDRESS);
  await page.goto(`${BASE_URL}/solana`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // The connect button is in the server HTML. A click before React hydrates is
  // discarded, and the picker never opens. Wait until the button has props.
  await page.waitForFunction(connectButtonReady, { timeout: 20000 });
  return {
    page,
    pageErrors,
    async close() {
      await context.close();
    },
  };
}

async function openPicker(page, pageErrors = []) {
  await page.waitForFunction(connectButtonReady, { timeout: 20000 });
  await page.$$eval('button', (nodes) => {
    const button = nodes.find((node) => node.textContent.trim() === 'Connect Solana wallet');
    if (!button) throw new Error('Connect Solana wallet button missing');
    button.click();
  });
  try {
    await page.waitForSelector('[role="dialog"]', { timeout: 15000 });
  } catch (error) {
    const text = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
    throw new Error(`Wallet picker did not open. pageErrors=${pageErrors.join(' | ') || 'none'}\n${text.slice(0, 800)}`, { cause: error });
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
}

async function pickerSnapshot(page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const links = [...(dialog?.querySelectorAll('a') || [])].map((node) => ({
      text: node.innerText.replace(/\s+/g, ' ').trim(),
      href: node.href,
    }));
    const buttons = [...(dialog?.querySelectorAll('button') || [])].map((node) => node.innerText.replace(/\s+/g, ' ').trim());
    return {
      text: dialog?.innerText || '',
      links,
      buttons,
      href: window.location.href,
    };
  });
}

test('iPhone Safari offers Open in Phantom and Solflare browse links for the current page', { timeout: 60000 }, async () => {
  const session = await openSolana({ userAgent: IPHONE_SAFARI });
  try {
    await openPicker(session.page, session.pageErrors);
    const snap = await pickerSnapshot(session.page);
    if (!snap.text.includes('Open in Phantom') || !snap.text.includes('Open in Solflare')) {
      throw new Error(`iPhone Safari picker was ${JSON.stringify(snap)}`);
    }
    if (snap.text.includes('Install Phantom') || snap.text.includes('Use Installed Wallet')) {
      throw new Error(`iPhone Safari offered install or MWA: ${snap.text}`);
    }
    const phantom = snap.links.find((link) => link.text.includes('Open in Phantom'));
    const solflare = snap.links.find((link) => link.text.includes('Open in Solflare'));
    if (!phantom || !solflare) throw new Error(`browse links missing: ${JSON.stringify(snap.links)}`);
    const current = new URL(snap.href);
    const phantomTarget = decodeBrowseTarget(phantom.href);
    const expected = new URL(current.href);
    expected.searchParams.set('wallet', 'phantom');
    if (phantomTarget.pageUrl !== expected.href) {
      throw new Error(`Phantom browse target ${phantomTarget.pageUrl} != ${expected.href}`);
    }
    const expectedRef = `${current.origin}${current.pathname}${current.search}${current.hash}`;
    if (phantomTarget.ref !== expectedRef) {
      throw new Error(`Phantom browse ref ${phantomTarget.ref} != ${expectedRef}`);
    }
    if (phantom.href.includes('phantom.com/download') || phantom.href.includes('/download')) {
      throw new Error(`Phantom browse link pointed at an install page: ${phantom.href}`);
    }
    const titleBox = await session.page.$eval('#solana-wallet-title', (node) => {
      const box = node.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    });
    if (titleBox.top < 0 || titleBox.height < 1) {
      throw new Error(`wallet picker title clipped: ${JSON.stringify(titleBox)}`);
    }
    if (!solflare.href.includes('/ul/v1/browse/')) {
      throw new Error(`Solflare browse href was ${solflare.href}`);
    }
    if (!phantom.href.startsWith('https://phantom.com/ul/browse/') || phantom.href.includes('/download')) {
      throw new Error(`Phantom browse href was ${phantom.href}`);
    }
    const tag = await session.page.$eval('a[href^="https://phantom.com/ul/browse/"]', (node) => node.tagName);
    if (tag !== 'A') throw new Error(`Phantom browse control was ${tag}`);
    await session.page.setRequestInterception(true);
    const tapped = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Phantom browse tap did not navigate')), 10000);
      session.page.on('request', (request) => {
        if (!request.url().startsWith('https://phantom.com/ul/browse/')) {
          request.continue();
          return;
        }
        clearTimeout(timer);
        request.abort();
        resolve(request.url());
      });
    });
    await session.page.click('a[href^="https://phantom.com/ul/browse/"]');
    const navigated = await tapped;
    if (!navigated.includes(encodeURIComponent('/solana'))) {
      throw new Error(`Phantom tap opened ${navigated}`);
    }
  } finally {
    await session.close();
  }
});

test('iPhone Chrome offers browse links and does not list Mobile Wallet Adapter', { timeout: 60000 }, async () => {
  const session = await openSolana({ userAgent: IPHONE_CHROME });
  try {
    await openPicker(session.page, session.pageErrors);
    const snap = await pickerSnapshot(session.page);
    if (!snap.text.includes('Open in Phantom')) throw new Error(`iPhone Chrome picker was ${snap.text}`);
    if (snap.text.includes('Install Phantom') || snap.text.includes('Use Installed Wallet')) {
      throw new Error(`iPhone Chrome offered install or MWA: ${snap.text}`);
    }
  } finally {
    await session.close();
  }
});

test('iPad Safari with a desktop-class UA offers browse links instead of install links', { timeout: 60000 }, async () => {
  const session = await openSolana({
    userAgent: IPAD_DESKTOP,
    touchPoints: 5,
    width: 820,
    height: 1180,
  });
  try {
    await openPicker(session.page, session.pageErrors);
    const snap = await pickerSnapshot(session.page);
    if (!snap.text.includes('Open in Phantom') || snap.text.includes('Install Phantom')) {
      throw new Error(`iPad desktop-class picker was ${snap.text}`);
    }
  } finally {
    await session.close();
  }
});

test('Android Chrome keeps Use Installed Wallet and still offers browse links', { timeout: 60000 }, async () => {
  const session = await openSolana({ userAgent: ANDROID_CHROME });
  try {
    await openPicker(session.page, session.pageErrors);
    const snap = await pickerSnapshot(session.page);
    if (!snap.text.includes('Use Installed Wallet')) {
      throw new Error(`Android Chrome picker was ${snap.text}`);
    }
    const titleBox = await session.page.$eval('#solana-wallet-title', (node) => node.getBoundingClientRect().top);
    if (titleBox < 0) throw new Error(`Android wallet picker title clipped at ${titleBox}`);
    if (!snap.text.includes('Open in Phantom') || !snap.text.includes('Open in Solflare')) {
      throw new Error(`Android Chrome missing browse links: ${snap.text}`);
    }
    if (snap.text.includes('Install Phantom')) {
      throw new Error(`Android Chrome offered install links: ${snap.text}`);
    }
  } finally {
    await session.close();
  }
});

test('Phantom in-app browser connects the injected wallet without a browse link', { timeout: 60000 }, async () => {
  const session = await openSolana({ userAgent: PHANTOM_IOS, injectPhantom: true });
  try {
    await session.page.waitForFunction(() => Boolean(window.phantom?.solana), { timeout: 5000 });
    await openPicker(session.page, session.pageErrors);
    const snap = await pickerSnapshot(session.page);
    if (snap.text.includes('Open in Phantom') || snap.text.includes('Install Phantom')) {
      throw new Error(`in-app picker deep-linked: ${snap.text}`);
    }
    const clicked = await session.page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const button = [...(dialog?.querySelectorAll('button') || [])].find((node) => (
        node.textContent.includes('Phantom') && !node.textContent.includes('Close')
      ));
      if (!button) return false;
      button.click();
      return true;
    });
    if (!clicked) throw new Error(`Phantom connect button missing: ${snap.text}`);
    await session.page.waitForFunction(() => document.body.innerText.includes('Connected'), { timeout: 15000 });
    const body = await session.page.evaluate(() => document.body.innerText);
    if (!body.includes(ADDRESS.slice(0, 4))) {
      throw new Error(`connected address missing from ${body.slice(0, 400)}`);
    }
  } finally {
    await session.close();
  }
});

test('desktop Chrome still offers install links and hides Mobile Wallet Adapter', { timeout: 60000 }, async () => {
  const session = await openSolana({
    userAgent: DESKTOP_CHROME,
    touchPoints: 0,
    width: 1280,
    height: 900,
  });
  try {
    await openPicker(session.page, session.pageErrors);
    const snap = await pickerSnapshot(session.page);
    if (!snap.text.includes('Install Phantom') || !snap.text.includes('Install Solflare')) {
      throw new Error(`desktop picker was ${snap.text}`);
    }
    if (snap.text.includes('Open in Phantom') || snap.text.includes('Use Installed Wallet')) {
      throw new Error(`desktop picker changed: ${snap.text}`);
    }
  } finally {
    await session.close();
  }
});
