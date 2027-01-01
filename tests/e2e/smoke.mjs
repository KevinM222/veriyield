/**
 * Browser smoke tests against `next build && next start`.
 * The injected wallet and the RPC fixture both refuse signing methods.
 *
 *   npm run test:e2e
 */
import { after, before, test } from 'node:test';
import puppeteer from 'puppeteer-core';
import { installWallet } from './wallet-stub.mjs';
import {
  createScenario,
  isJsonRpc,
  rpcResponse,
  shouldHold,
} from './rpc-fixtures.mjs';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';
const ADDRESS = '0x1234567890abcdef1234567890abcdef123456ab';
const SHORT = '0x12…aB';

const CHAINS = [
  { id: 8453, name: 'Base' },
  { id: 1, name: 'Ethereum' },
  { id: 42161, name: 'Arbitrum' },
  { id: 10, name: 'Optimism' },
  { id: 137, name: 'Polygon' },
  { id: 43114, name: 'Avalanche' },
  { id: 4663, name: 'Robinhood Chain' },
  { id: 84532, name: 'Base Sepolia' },
];

const FAUCET = [
  { symbol: 'USDT', address: '0x0a215d8ba66387dca84b284d18c3b4ec3de6e54a', decimals: 6 },
  { symbol: 'WBTC', address: '0x54114591963cf60ef3aa63befd6ec263d98145a4', decimals: 8 },
  { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
  { symbol: 'cbETH', address: '0xd171b9694f7a2597ed006d41f7509aad4b485c4b', decimals: 18 },
  { symbol: 'LINK', address: '0x810d46f9a9027e28f9b01f75e2bdde839da61115', decimals: 18 },
];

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

function fundFaucet(scenario) {
  for (const token of FAUCET) {
    scenario.tokenBalances.set(token.address.toLowerCase(), 10n ** BigInt(token.decimals));
  }
}

function statusFixture() {
  return {
    ok: true,
    schema: 'veriyield.chainlink-status/v1',
    severity: 'warning',
    summary: 'FAIL: 31/32 checks passed',
    passed: 31,
    total: 32,
    failedChecks: [{ profile: 'sepolia', name: 'reporter-freshness', severity: 'warning' }],
    checkedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
    runner: { type: 'off-chain-runner', creDonRun: false },
  };
}

// Shape of /api/chainlink-status when the RPC data looked stale (dataQuality.status 'degraded', rpc-data-sanity per profile).
function degradedStatusFixture() {
  const sanity = (profile) => ({ profile, name: 'rpc-data-sanity', severity: 'warning' });
  return {
    ...statusFixture(),
    summary: 'DEGRADED: 63/66 checks passed (stale RPC data on base, sepolia, sepoliaV2: unverified, not critical)',
    passed: 63,
    total: 66,
    failedChecks: [sanity('base'), sanity('sepolia'), sanity('sepoliaV2')],
    dataQuality: { status: 'degraded', readBlock: 'latest', degradedProfiles: ['base', 'sepolia', 'sepoliaV2'], sanityFlaggedProfiles: ['base', 'sepolia', 'sepoliaV2'], laggingEndpoints: [], chains: [] },
  };
}

async function openSession() {
  const scenario = createScenario();
  scenario.account = ADDRESS.toLowerCase();
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.setViewport({ width: 1280, height: 900 });
  const held = [];
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    // The status route runs checks over live public RPCs on the server, so the browser test serves a fixed answer.
    if (request.method() === 'GET' && url.startsWith(BASE_URL) && new URL(url).pathname === '/api/chainlink-status') {
      const failing = scenario.statusMode === 'error';
      request.respond({
        status: failing ? 503 : 200,
        contentType: 'application/json',
        body: JSON.stringify(failing ? { ok: false, error: 'unavailable' } : scenario.statusMode === 'degraded' ? degradedStatusFixture() : statusFixture()),
      }).catch(() => {});
      return;
    }
    if (request.method() === 'GET' && url.startsWith(BASE_URL) && new URL(url).pathname === '/api/agent-activity') {
      const mode = scenario.agentActivityMode || 'simulation';
      if (mode === 'error') {
        request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'unavailable' }),
        }).catch(() => {});
        return;
      }
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mode === 'live' ? liveAgentActivityFixture() : simulationAgentActivityFixture()),
      }).catch(() => {});
      return;
    }
    if (request.method() === 'GET' && url.startsWith(BASE_URL) && new URL(url).pathname === '/api/chain-status') {
      const mode = scenario.chainStatusMode || 'fallback';
      if (mode === 'error') {
        request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'unavailable' }),
        }).catch(() => {});
        return;
      }
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mode === 'index' ? indexChainStatusFixture() : fallbackChainStatusFixture()),
      }).catch(() => {});
      return;
    }
    if (request.method() === 'OPTIONS' && !url.startsWith(BASE_URL)) {
      request.respond({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*',
        },
      }).catch(() => {});
      return;
    }
    if (request.method() !== 'POST') {
      request.continue().catch(() => {});
      return;
    }
    let body;
    try {
      body = JSON.parse(request.postData() || '');
    } catch {
      request.continue().catch(() => {});
      return;
    }
    if (!isJsonRpc(body)) {
      request.continue().catch(() => {});
      return;
    }
    if (shouldHold(body, scenario)) {
      held.push(request);
      return;
    }
    request.respond({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(rpcResponse(body, scenario, url)),
    }).catch(() => {});
  });
  scenario.release = () => {
    scenario.holdReads = false;
    const pending = held.splice(0);
    for (const request of pending) {
      let body = null;
      try {
        body = JSON.parse(request.postData() || '');
      } catch {
        request.continue().catch(() => {});
        continue;
      }
      request.respond({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(rpcResponse(body, scenario, request.url())),
      }).catch(() => {});
    }
  };
  await page.evaluateOnNewDocument(installWallet, ADDRESS);
  return {
    page,
    scenario,
    pageErrors,
    async close() {
      scenario.release();
      await context.close();
    },
  };
}

// Closed <details> content is not in innerText. Read the page as if every
// Details section were open, without changing what the user sees.
async function pageText(page) {
  return page.evaluate(() => {
    const closed = [...document.querySelectorAll('details:not([open])')];
    closed.forEach((node) => { node.open = true; });
    const text = document.body?.innerText || '';
    closed.forEach((node) => { node.open = false; });
    return text;
  });
}

async function expectText(page, value, timeout = 20000) {
  try {
    await page.waitForFunction(
      (expected) => {
        const closed = [...document.querySelectorAll('details:not([open])')];
        closed.forEach((node) => { node.open = true; });
        const found = (document.body?.innerText || '').includes(expected);
        closed.forEach((node) => { node.open = false; });
        return found;
      },
      { timeout },
      value,
    );
  } catch (error) {
    const text = await pageText(page);
    const calls = await page.evaluate(() => (window.__veriyieldMock?.calls || []).map((call) => call.method)).catch(() => []);
    throw new Error(`Timed out waiting for ${JSON.stringify(value)}.\ncalls: ${calls.join(', ')}\n${text.slice(0, 1800)}`, { cause: error });
  }
}

async function assertAbsent(page, value) {
  const text = await pageText(page);
  if (text.includes(value)) throw new Error(`Page included ${JSON.stringify(value)}`);
}

async function assertNeverSigned(session) {
  const refused = await session.page.evaluate(() => window.__veriyieldMock?.refused || []);
  const forbidden = [...refused, ...session.scenario.forbidden];
  if (forbidden.length) {
    throw new Error(`A smoke test was asked to sign or send: ${forbidden.join(', ')}`);
  }
  const crash = session.pageErrors.filter((message) => !/walletconnect|reown|project id/i.test(message));
  if (crash.length) throw new Error(`Page error: ${crash.join('\n')}`);
}

async function goto(page, path) {
  await page.goto(`${BASE_URL}${path}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
}

async function clickTestId(page, testId) {
  const selector = `[data-testid="${testId}"]`;
  await page.waitForSelector(selector, { visible: true, timeout: 20000 });
  await page.$eval(selector, (node) => {
    node.scrollIntoView({ block: 'center' });
    node.click();
  });
}

async function connect(page, { chainId = '0x1', mode = 'switch', delay = 0 } = {}) {
  await page.waitForSelector('[data-testid="rk-connect-button"]', { visible: true, timeout: 20000 });
  await page.evaluate((next) => {
    const state = window.__veriyieldMock;
    state.chainId = next.chainId;
    state.mode = next.mode;
    state.connectDelay = next.delay;
    window.ethereum.chainId = next.chainId;
  }, { chainId, mode, delay });
  let lastCalls = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = await page.evaluate(() => (window.__veriyieldMock?.calls || []).length);
    await clickTestId(page, 'rk-connect-button');
    await page.waitForSelector('[data-testid="rk-wallet-option-metaMask"]', { visible: true, timeout: 15000 });
    await clickTestId(page, 'rk-wallet-option-metaMask');
    try {
      await page.waitForFunction((start) => {
        const calls = window.__veriyieldMock?.calls || [];
        return calls.slice(start).some((call) => (
          call.method === 'eth_requestAccounts' || call.method === 'wallet_requestPermissions'
        ));
      }, { timeout: 5000 }, before);
      return;
    } catch {
      lastCalls = await page.evaluate(() => (window.__veriyieldMock?.calls || []).map((call) => call.method));
      await page.keyboard.press('Escape').catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw new Error(`MetaMask click did not request accounts (${lastCalls.join(', ') || 'no calls'})`);
}

async function chooseChain(page, chainId) {
  await page.keyboard.press('Escape').catch(() => {});
  await clickTestId(page, 'rk-chain-button');
  const selector = `[data-testid="rk-chain-option-${chainId}"]`;
  await page.waitForSelector(selector, { timeout: 10000 });
  const disabled = await page.$eval(selector, (node) => node.disabled);
  if (disabled) throw new Error(`chain ${chainId} is not selectable`);
  await page.$eval(selector, (node) => {
    node.scrollIntoView({ block: 'center' });
    node.click();
  });
}

async function chainOptions(page) {
  await clickTestId(page, 'rk-chain-button');
  await page.waitForSelector('[data-testid="rk-chain-option-84532"]', { timeout: 10000 });
  return page.$$eval('[data-testid^="rk-chain-option-"]', (nodes) => nodes
    .filter((node) => !node.getAttribute('data-testid').includes('icon'))
    .map((node) => ({
      id: node.getAttribute('data-testid'),
      text: node.innerText.replace(/\s+/g, ' ').trim(),
      disabled: node.disabled,
    })));
}

// Deposit and Withdraw forms sit behind the Deposit | Withdraw tabs.
async function setActionTab(page, tab) {
  await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll('[aria-label="Vault action"] button')]
      .find((node) => node.textContent.trim() === (wanted === 'withdraw' ? 'Withdraw' : 'Deposit'));
    if (button && button.getAttribute('aria-pressed') !== 'true') button.click();
  }, tab);
}

async function setWithdrawMode(page, mode) {
  await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll('[aria-label="Amount in"] button')]
      .find((node) => node.textContent.trim() === (wanted === 'shares' ? 'Shares' : 'USDC'));
    if (button && button.getAttribute('aria-pressed') !== 'true') button.click();
  }, mode);
}

// Redeem lives in the one Withdraw panel, behind "Amount in: Shares".
async function vaultButtons(page, title) {
  const redeem = title === 'Redeem';
  await setActionTab(page, title === 'Deposit' ? 'deposit' : 'withdraw');
  if (redeem) await setWithdrawMode(page, 'shares');
  const buttons = await page.evaluate((heading) => {
    const node = [...document.querySelectorAll('h3')].find((item) => item.textContent.trim() === heading);
    // The heading sits in a small flex row next to its "?" help button.
    const field = node?.parentElement?.parentElement;
    if (!field) return null;
    return [...field.querySelectorAll('button')]
      .filter((button) => !['?', 'ⓘ'].includes(button.textContent.trim()))
      .map((button) => ({
        text: button.textContent.trim(),
        disabled: button.disabled,
      }));
  }, redeem ? 'Withdraw' : title);
  if (redeem) {
    await setWithdrawMode(page, 'usdc');
  }
  if (title !== 'Deposit') await setActionTab(page, 'deposit');
  if (redeem) return buttons ? buttons.filter((button) => button.text !== 'Withdraw') : null;
  return buttons;
}

async function openFieldTab(page, placeholder) {
  if (placeholder === 'USDC assets' || placeholder === 'Shares') await setActionTab(page, 'withdraw');
  if (placeholder === 'Shares') await setWithdrawMode(page, 'shares');
  else if (placeholder === 'USDC amount') await setActionTab(page, 'deposit');
}

async function typeAmount(page, placeholder, value) {
  await openFieldTab(page, placeholder);
  const input = await page.waitForSelector(`input[placeholder="${placeholder}"]`, { timeout: 15000 });
  await input.click({ clickCount: 3 });
  await input.type(value);
}

async function replaceAmount(page, placeholder, value) {
  await openFieldTab(page, placeholder);
  await page.waitForSelector(`input[placeholder="${placeholder}"]`, { timeout: 15000 });
  await page.$eval(`input[placeholder="${placeholder}"]`, (node, next) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, next);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

test('landing page does not prompt a wallet and links both dashboards', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/');
    await expectText(session.page, 'Multichain Dashboard');
    await expectText(session.page, 'Solana Dashboard');
    const links = await session.page.$$eval('a', (nodes) => nodes.map((node) => ({
      text: node.textContent.trim(),
      href: node.getAttribute('href'),
    })));
    const evm = links.find((link) => link.text === 'Multichain Dashboard');
    const solana = links.find((link) => link.text === 'Solana Dashboard');
    if (!evm || evm.href !== '/dashboard') throw new Error(`EVM link was ${JSON.stringify(evm)}`);
    if (!solana || solana.href !== '/solana') throw new Error(`Solana link was ${JSON.stringify(solana)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const calls = await session.page.evaluate(() => (window.__veriyieldMock?.calls || []).map((call) => call.method));
    if (calls.includes('eth_requestAccounts')) throw new Error(`landing page requested accounts: ${calls.join(', ')}`);
    if (await session.page.$('[data-testid="rk-connect-button"]')) throw new Error('landing page rendered a connect button');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('dashboard checklist starts disconnected and does not request a wallet', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await expectText(session.page, '1. Now');
    await expectText(session.page, 'Connect a wallet');
    const mainCount = await session.page.$$eval('main', (nodes) => nodes.length);
    if (mainCount < 1) throw new Error('dashboard has no main landmark');
    const missingAlt = await session.page.$$eval('img', (nodes) => nodes.filter((node) => !node.hasAttribute('alt')).length);
    if (missingAlt) throw new Error(`dashboard images missing alt: ${missingAlt}`);
    const favicon = await fetch(`${BASE_URL}/favicon.ico`);
    if (!favicon.ok) throw new Error(`favicon.ico returned ${favicon.status}`);
    await expectText(session.page, 'Connect a wallet, then choose Base Sepolia');
    await new Promise((resolve) => setTimeout(resolve, 800));
    const settled = await pageText(session.page);
    if (settled.includes('Connecting… check your wallet')) {
      throw new Error('checklist said Connecting while no wallet attempt was in flight');
    }
    await expectText(session.page, 'Chainlink checks: 31/32 pass');
    await expectText(session.page, 'warning: reporter-freshness');
    await expectText(session.page, 'checked 2 min ago');
    await expectText(session.page, 'off-chain runner, not a CRE DON run');
    await assertAbsent(session.page, 'Not running yet');
    await assertAbsent(session.page, 'Not monitoring');
    await expectText(session.page, '"Chainlink Secured" is preview only');
    await expectText(session.page, 'CRE Verified: Preview, not live');
    await expectText(session.page, 'Sample chart (Preview)');
    await assertAbsent(session.page, 'Vault limits could not be read.');
    const early = await pageText(session.page);
    if (early.includes('Wallet connected')) throw new Error('checklist claimed a wallet before connect');
    if (early.includes('Later')) throw new Error('checklist still uses Later');
    if (!early.includes('To do')) throw new Error('upcoming steps were not marked To do');
    if (early.includes('EVM Chains')) throw new Error('dashboard introduced EVM Chains wording');
    const calls = await session.page.evaluate(() => (window.__veriyieldMock?.calls || []).map((call) => call.method));
    if (calls.includes('eth_requestAccounts')) throw new Error('dashboard requested accounts before Connect');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('SI Agent panel says Degraded, not a normal pass, when the status route reports degraded data', { timeout: 60000 }, async () => {
  const session = await openSession();
  session.scenario.statusMode = 'degraded';
  try {
    await goto(session.page, '/dashboard');
    await expectText(session.page, 'Degraded: 63/66 pass · rpc-data-sanity ×3');
    await expectText(session.page, 'unverified, not a confirmed failure');
    await expectText(session.page, '"Chainlink Secured" is preview only');
    await assertAbsent(session.page, 'Chainlink checks: 63/66');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('SI Agent panel says the checks are unavailable when the status route fails', { timeout: 60000 }, async () => {
  const session = await openSession();
  session.scenario.statusMode = 'error';
  try {
    await goto(session.page, '/dashboard');
    await expectText(session.page, 'Chainlink checks unavailable');
    await expectText(session.page, 'nothing is being reported right now');
    await expectText(session.page, 'CRE Verified: Preview, not live');
    await assertAbsent(session.page, 'checks: 31/32');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('RainbowKit connect moves the checklist through connecting and connected', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await expectText(session.page, 'Connect a wallet');
    await session.page.waitForSelector('[data-connect-phase="settled"]', { timeout: 20000 });
    await connect(session.page, { delay: 1500 });
    await expectText(session.page, 'Connecting… check your wallet');
    await expectText(session.page, 'Wallet connected');
    await expectText(session.page, SHORT);
    await expectText(session.page, '1. Done');
    await expectText(session.page, '2. Now');
    await expectText(session.page, 'network menu');
    const chainButtons = await session.page.$$eval('[data-testid="rk-chain-button"]', (nodes) => nodes.length);
    if (chainButtons !== 1) throw new Error(`expected one chain button, saw ${chainButtons}`);
    const text = await pageText(session.page);
    if (text.includes('Switch to Base Sepolia')) throw new Error('an extra switch button is on the page');
    if (text.includes('EVM Chains')) throw new Error('connect flow introduced EVM Chains wording');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('the one network dropdown lists every chain and switching updates the page', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await connect(session.page);
    await expectText(session.page, 'Wallet connected');
    const options = await chainOptions(session.page);
    const listed = options.filter((option) => option.id !== 'rk-chain-option-disconnect');
    if (listed.length !== CHAINS.length) {
      throw new Error(`chain options were ${JSON.stringify(listed)}`);
    }
    for (const chain of CHAINS) {
      const option = listed.find((item) => item.id === `rk-chain-option-${chain.id}`);
      if (!option) throw new Error(`missing chain ${chain.id}`);
      if (!option.text.includes(chain.name)) throw new Error(`chain ${chain.id} was labeled ${JSON.stringify(option.text)}`);
    }
    await assertAbsent(session.page, 'EVM Chains');
    await chooseChain(session.page, 8453);
    await expectText(session.page, 'Aave V3 USDC supply rate (live)');
    await expectText(session.page, 'variable · from Aave');
    await expectText(session.page, 'the official mainnet vault is not deployed');
    await expectText(session.page, 'The Base Sepolia testnet vault below is live.');
    const onBase = await session.page.evaluate(() => window.__veriyieldMock.chainId);
    if (onBase !== '0x2105') throw new Error(`Base switch left chain ${onBase}`);
    await assertAbsent(session.page, 'Vault limits could not be read.');

    await chooseChain(session.page, 137);
    await expectText(session.page, 'Aave V3 USDC supply rate (live)');
    await expectText(session.page, '1.0000 POL');
    const polygonText = await pageText(session.page);
    if (polygonText.includes('MATIC') || polygonText.includes('WMATIC')) throw new Error('Polygon used a MATIC name');
    await assertNoStandaloneActions(session.page, 'Polygon');
    // Off Base Sepolia the Guardrails card still reads the Base Sepolia testnet vault.
    await expectText(session.page, 'Strategy cap: 100% of vault assets (now about 0 USDC) · hard max 40,000 USDC');
    const polygonGuardrails = await guardrailsCardText(session.page);
    if (!polygonGuardrails.includes('Base Sepolia testnet')) throw new Error('Polygon guardrails were not labeled Base Sepolia testnet: ' + polygonGuardrails);
    if (polygonGuardrails.includes('Preview: on-chain guardrails')) throw new Error('Polygon guardrails card was blank: ' + polygonGuardrails);

    await chooseChain(session.page, 84532);
    await expectText(session.page, 'This wallet is on Base Sepolia.');
    await expectText(session.page, 'Sequencer check: bypassed (testnet)');
    await expectText(session.page, 'Hook cap 1,000,000,000 USDC');
    await expectText(session.page, 'USDC/USD $1.00');
    await expectText(session.page, 'Aave V3 USDC supply rate (live)');
    await expectText(session.page, 'Realized vault return: not enough price-per-share history.');
    await expectText(session.page, 'Deposit cap: 1,000,000,000 USDC');
    const riskCard = await session.page.evaluate(() => {
      const heading = [...document.querySelectorAll('h2')].find((node) => node.textContent.includes('Guardrails (on-chain)'));
      return heading?.parentElement?.innerText || '';
    });
    if (riskCard.includes('remaining room')) throw new Error('the risk card repeated the vault card remaining room');
    await expectText(session.page, 'Idle floor: 0% (no minimum idle required)');
    await expectText(session.page, 'Epoch move cap: 25% · cooldown 1 hour');
    await expectText(session.page, 'Sample chart (Preview)');
    await expectText(session.page, 'CRE Verified: Preview, not live');
    await expectText(session.page, '"Chainlink Secured" is preview only');
    await expectText(session.page, 'Strategy is not active');
    await expectText(session.page, 'No report has been recorded yet. Stale.');
    await expectText(session.page, 'Idle 0 USDC · In the strategy 0 USDC.');
    await expectText(session.page, 'No keeper registered.');
    const keeperText = await pageText(session.page);
    if (keeperText.includes('running on a schedule')) throw new Error('the keeper line still claims a schedule');
    await expectText(session.page, 'Allocator not registered.');
    const sepoliaCard = await pageText(session.page);
    if (sepoliaCard.includes('Not running yet')) throw new Error('Base Sepolia still uses the preview agent headline');
    if (/\bActive\b/.test(sepoliaCard)) throw new Error('Base Sepolia labeled the agent Active');
    await expectText(session.page, 'Withdraw or redeem');
    // On Base Sepolia the Testnet vault panel is the only Deposit and Withdraw.
    await assertAbsent(session.page, 'Use the Testnet vault above.');
    const sepoliaActions = await session.page.$$eval('button', (nodes) => nodes
      .filter((node) => !node.hasAttribute('aria-pressed'))
      .map((node) => node.textContent.trim())
      .filter((text) => text === 'Deposit' || text === 'Withdraw'));
    if (sepoliaActions.filter((text) => text === 'Deposit').length !== 1 || sepoliaActions.filter((text) => text === 'Withdraw').length !== 0) {
      throw new Error('Base Sepolia Deposit tab should show one Deposit action: ' + JSON.stringify(sepoliaActions));
    }
    await setActionTab(session.page, 'withdraw');
    const sepoliaWithdraw = await session.page.$$eval('button', (nodes) => nodes
      .filter((node) => !node.hasAttribute('aria-pressed'))
      .map((node) => node.textContent.trim())
      .filter((text) => text === 'Deposit' || text === 'Withdraw'));
    if (sepoliaWithdraw.filter((text) => text === 'Withdraw').length !== 1 || sepoliaWithdraw.filter((text) => text === 'Deposit').length !== 0) {
      throw new Error('Base Sepolia Withdraw tab should show one Withdraw action: ' + JSON.stringify(sepoliaWithdraw));
    }
    await setActionTab(session.page, 'deposit');
    const onSepolia = await session.page.evaluate(() => window.__veriyieldMock.chainId);
    if (onSepolia !== '0x14a34') throw new Error(`Base Sepolia switch left chain ${onSepolia}`);
    const text = await pageText(session.page);
    if (text.includes('Target ~8.4% APY')) throw new Error('Base Sepolia still shows the mainnet preview APY');
    if (text.includes('USDC/USD not available')) throw new Error('Base Sepolia still says the USDC feed is missing');
    if (text.includes('Aave V3 USDC is not deployed')) throw new Error('Base Sepolia still says Aave is missing');
    if (text.includes('Price feed not available')) throw new Error('Base Sepolia still says the price feed is missing');
    if (text.includes('No L2 sequencer feed')) throw new Error('Base Sepolia still treats the missing sequencer feed as a failure');
    if (text.includes('EVM Chains')) throw new Error('chain list introduced EVM Chains wording');
    const chainButtons = await session.page.$$eval('[data-testid="rk-chain-button"]', (nodes) => nodes.length);
    if (chainButtons !== 1) throw new Error(`expected one chain button after switching, saw ${chainButtons}`);
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a 4001 switch rejection says Switch cancelled and stays on the chain', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await connect(session.page, { mode: 'reject' });
    await expectText(session.page, '2. Now');
    await chooseChain(session.page, 84532);
    await expectText(session.page, 'Switch cancelled.');
    const after = await session.page.evaluate(() => ({
      chainId: window.__veriyieldMock.chainId,
      added: window.__veriyieldMock.calls.filter((call) => call.method === 'wallet_addEthereumChain').length,
      text: document.body.innerText,
    }));
    if (after.chainId !== '0x1') throw new Error(`rejection changed chain to ${after.chainId}`);
    if (after.added !== 0) throw new Error('a cancelled switch tried to add a chain');
    if (!after.text.includes('2. Now')) throw new Error('checklist left the network step after a cancelled switch');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a 4902 switch rejection names the missing Base Sepolia chain', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await connect(session.page, { mode: 'unknown-fail' });
    await expectText(session.page, '2. Now');
    await chooseChain(session.page, 84532);
    await expectText(session.page, "Your wallet doesn't have Base Sepolia yet (chain id 84532).");
    const after = await session.page.evaluate(() => window.__veriyieldMock.chainId);
    if (after !== '0x1') throw new Error(`failed add left chain ${after}`);
    await assertAbsent(session.page, 'Switch cancelled.');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Base Sepolia position is pending, then a nonzero position enables deposit, withdraw, and redeem', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.holdReads = true;
    session.scenario.usdcBalance = 2_000_000n;
    session.scenario.allowance = 0n;
    session.scenario.shares = 1_500_000n;
    session.scenario.shareValue = 1_500_000n;
    session.scenario.maxDeposit = 997_490_000_000n;
    session.scenario.maxWithdraw = 10_000_000n;
    session.scenario.maxRedeem = 1_500_000n;
    session.scenario.totalAssets = 50_000_000n;
    fundFaucet(session.scenario);
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Reading vault balances…');
    await expectText(session.page, 'Your vault shares: …');
    await expectText(session.page, 'Share value: …');
    await expectText(session.page, 'Wallet USDC (Base Sepolia): …');
    const pendingText = await pageText(session.page);
    if (pendingText.includes('Your vault shares: 0')) throw new Error('a pending read was shown as zero shares');
    if (pendingText.includes('Share value: 0')) throw new Error('a pending share value was shown as zero');
    await typeAmount(session.page, 'USDC amount', '1');
    await typeAmount(session.page, 'USDC assets', '1');
    await setWithdrawMode(session.page, 'shares');
    await typeAmount(session.page, 'Shares', '1');
    await setWithdrawMode(session.page, 'usdc');
    await expectText(session.page, 'Vault limit is still loading.');
    const pendingButtons = {
      deposit: await vaultButtons(session.page, 'Deposit'),
      withdraw: await vaultButtons(session.page, 'Withdraw'),
      redeem: await vaultButtons(session.page, 'Redeem'),
    };
    for (const [name, buttons] of Object.entries(pendingButtons)) {
      if (!buttons || buttons.some((button) => !button.disabled)) {
        throw new Error(`pending ${name} buttons were ${JSON.stringify(buttons)}`);
      }
    }

    session.scenario.release();
    await expectText(session.page, 'Your vault shares: 1.5');
    await expectText(session.page, 'Share value: 1.5 USDC');
    await expectText(session.page, 'Wallet USDC (Base Sepolia): 2 USDC');
    await expectText(session.page, '4. Done');
    await expectText(session.page, 'Your vault shares: 1.5 vyUSDC-test.');
    await expectText(session.page, '5. Done');
    await expectText(session.page, 'Saved on this device only');
    await expectText(session.page, '6. Now');
    await expectText(session.page, '1.0000 ETH');
    for (const token of FAUCET) {
      await expectText(session.page, `1.0000 ${token.symbol}`);
    }
    await expectText(session.page, '1.5000 vyUSDC-test');
    await expectText(session.page, '2.0000 USDC');
    await expectText(session.page, 'Deposit limit: 997,490 USDC');
    const settled = await pageText(session.page);
    if (settled.includes('WPOL') || /\bPOL\b/.test(settled)) {
      throw new Error('Base Sepolia portfolio listed a Polygon token');
    }
    if (settled.includes('Live balance')) throw new Error('portfolio still shows Live balance');
    const deposit = await vaultButtons(session.page, 'Deposit');
    const withdraw = await vaultButtons(session.page, 'Withdraw');
    const redeem = await vaultButtons(session.page, 'Redeem');
    if (!deposit || deposit[0].text !== 'Approve, then deposit' || deposit[0].disabled) {
      throw new Error(`deposit button was ${JSON.stringify(deposit)}`);
    }
    if (!withdraw || withdraw[0].text !== 'Withdraw' || withdraw[0].disabled) {
      throw new Error(`withdraw button was ${JSON.stringify(withdraw)}`);
    }
    const redeemAll = redeem?.find((button) => button.text === 'Redeem all');
    const redeemSubmit = redeem?.find((button) => button.text === 'Redeem');
    if (!redeemAll || redeemAll.disabled || !redeemSubmit || redeemSubmit.disabled) {
      throw new Error(`redeem buttons were ${JSON.stringify(redeem)}`);
    }
    const simulated = await session.page.$$eval('button.px-8', (nodes) => nodes
      .filter((node) => node.textContent.trim() === 'Deposit' || node.textContent.trim() === 'Withdraw')
      .map((node) => ({ text: node.textContent.trim(), disabled: node.disabled })));
    if (simulated.length !== 0) {
      throw new Error('Base Sepolia still shows the duplicate Deposit/Withdraw buttons: ' + JSON.stringify(simulated));
    }
    const afterShortcut = await pageText(session.page);
    if (afterShortcut.includes('no vault is deployed here')) {
      throw new Error('Base Sepolia opened the no-vault deposit form');
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a failed Base Sepolia read stays unavailable and disables the vault buttons', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.failCalls = true;
    session.scenario.usdcBalance = 2_000_000n;
    session.scenario.shares = 1_500_000n;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'The vault balances could not be read.');
    await expectText(session.page, 'Your vault shares: Unavailable');
    await expectText(session.page, 'Share value: Unavailable');
    await expectText(session.page, 'Wallet USDC (Base Sepolia): Unavailable');
    const text = await pageText(session.page);
    if (text.includes('Your vault shares: 0')) throw new Error('a failed read was shown as zero shares');
    if (text.includes('Your vault shares: 1.5')) throw new Error('a failed read was shown as a balance');
    const retry = await session.page.$$eval('button', (nodes) => nodes
      .filter((node) => node.textContent.trim() === 'Retry')
      .map((node) => node.disabled));
    if (retry.length === 0 || retry.some(Boolean)) throw new Error(`retry buttons were ${JSON.stringify(retry)}`);
    for (const title of ['Deposit', 'Withdraw', 'Redeem']) {
      const buttons = await vaultButtons(session.page, title);
      if (!buttons || buttons.some((button) => !button.disabled)) {
        throw new Error(`failed ${title} buttons were ${JSON.stringify(buttons)}`);
      }
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a full withdraw reads back as a true zero, not a pending or failed position', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.usdcBalance = 5_000_000n;
    session.scenario.shares = 0n;
    session.scenario.shareValue = 0n;
    session.scenario.maxDeposit = 100_000_000n;
    session.scenario.maxWithdraw = 0n;
    session.scenario.maxRedeem = 0n;
    session.scenario.totalAssets = 0n;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Your vault shares: 0');
    await expectText(session.page, 'Share value: 0 USDC');
    await expectText(session.page, 'Wallet USDC (Base Sepolia): 5 USDC');
    await expectText(session.page, 'Max withdraw: 0 USDC');
    await expectText(session.page, 'Withdraw limit: 0 USDC');
    await expectText(session.page, 'Redeem limit: 0 vyUSDC-test');
    await expectText(session.page, 'No vault shares yet.');
    const text = await pageText(session.page);
    if (text.includes('Your vault shares: …') || text.includes('Your vault shares: Unavailable')) {
      throw new Error('a confirmed zero position was still pending or failed');
    }
    if (text.includes('Share value: …') || text.includes('Share value: Unavailable')) {
      throw new Error('a confirmed zero share value was still pending or failed');
    }
    if (text.includes('Withdraw limit: Unavailable') || text.includes('Redeem limit: Unavailable')) {
      throw new Error('a confirmed zero withdraw or redeem limit was shown as unavailable');
    }
    const redeem = await vaultButtons(session.page, 'Redeem');
    if (!redeem || redeem.some((button) => !button.disabled)) {
      throw new Error(`redeem stayed enabled at zero shares: ${JSON.stringify(redeem)}`);
    }
    const withdraw = await vaultButtons(session.page, 'Withdraw');
    if (!withdraw || !withdraw[0].disabled) throw new Error(`withdraw stayed enabled at a zero limit: ${JSON.stringify(withdraw)}`);
    await typeAmount(session.page, 'USDC amount', '1');
    await expectText(session.page, 'Approve, then deposit');
    const deposit = await vaultButtons(session.page, 'Deposit');
    if (!deposit || deposit[0].disabled) throw new Error(`deposit stayed disabled after USDC returned: ${JSON.stringify(deposit)}`);
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('clearing the activity log keeps finished checklist steps done', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.usdcBalance = 5_000_000_000n;
    session.scenario.shares = 0n;
    session.scenario.shareValue = 0n;
    session.scenario.maxDeposit = 100_000_000n;
    await goto(session.page, '/dashboard');
    await session.page.evaluate((address) => {
      const entries = [
        {
          id: 'deposit',
          timestamp: Date.now(),
          event: 'Deposit',
          chainId: 84532,
          chain: 'Base Sepolia',
          address,
          detail: 'Deposit of 5000 USDC.',
        },
        {
          id: 'redeem',
          timestamp: Date.now() + 1,
          event: 'Redeem',
          chainId: 84532,
          chain: 'Base Sepolia',
          address,
          detail: 'Redeem of 5000 shares.',
        },
      ];
      window.sessionStorage.setItem(`veriyield.activity.v1.${address}`, JSON.stringify(entries));
    }, ADDRESS.toLowerCase());
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, '5. Done');
    await expectText(session.page, '6. Done');
    await expectText(session.page, 'Redeemed.');
    await session.page.waitForFunction((address) => {
      const raw = window.localStorage.getItem(`veriyield.firstRun.progress.v1.${address}.84532`);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return parsed.activity === true && parsed.redeem === true;
    }, { timeout: 10000 }, ADDRESS.toLowerCase());
    const clicked = await session.page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Clear log');
      if (!button) return false;
      button.click();
      return true;
    });
    if (!clicked) throw new Error('Clear log was not available');
    await expectText(session.page, 'No activity yet for this wallet in this session.');
    await expectText(session.page, '5. Done');
    await expectText(session.page, '6. Done');
    await expectText(session.page, 'Redeemed.');
    const text = await pageText(session.page);
    if (text.includes('5. Now') || text.includes('6. Now') || text.includes('5. To do') || text.includes('6. To do')) {
      throw new Error('clearing the log unticked a finished checklist step');
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a rejected vault prompt is shown once and clears on the next action', { timeout: 90000 }, async () => {
  const session = await openSession();
  const rejected = 'Cancelled in your wallet. Nothing was sent.';
  try {
    session.scenario.usdcBalance = 5_000_000n;
    session.scenario.allowance = 0n;
    session.scenario.shares = 2_500_000n;
    session.scenario.shareValue = 2_500_000n;
    session.scenario.maxDeposit = 100_000_000n;
    session.scenario.maxWithdraw = 2_500_000n;
    session.scenario.maxRedeem = 2_500_000n;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Your vault shares: 2.5');
    await session.page.evaluate(() => {
      window.__veriyieldMock.txMode = 'reject';
    });
    await typeAmount(session.page, 'USDC amount', '1');
    await session.page.waitForFunction(() => {
      const heading = [...document.querySelectorAll('h3')].find((item) => item.textContent.trim() === 'Deposit');
      const button = heading && [...heading.parentElement.parentElement.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Approve, then deposit');
      return Boolean(button && !button.disabled);
    }, { timeout: 15000 });
    const clicked = await session.page.evaluate(() => {
      const heading = [...document.querySelectorAll('h3')].find((item) => item.textContent.trim() === 'Deposit');
      const button = [...heading.parentElement.parentElement.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Approve, then deposit');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    });
    if (!clicked) throw new Error('Approve, then deposit was not clickable');
    await expectText(session.page, rejected);
    const once = await pageText(session.page);
    const copies = once.split(rejected).length - 1;
    if (copies !== 1) throw new Error(`rejection was shown ${copies} times`);
    if (once.includes('Transaction rejected.')) throw new Error('rejection still uses the old sentence');
    if (once.includes('Transaction failed.')) throw new Error('a user rejection was described as an on-chain failure');

    await session.page.evaluate(() => {
      window.__veriyieldMock.txMode = 'refuse';
    });
    await typeAmount(session.page, 'USDC assets', '1');
    await session.page.waitForFunction(() => {
      const heading = [...document.querySelectorAll('h3')].find((item) => item.textContent.trim() === 'Withdraw');
      const button = heading && [...heading.parentElement.parentElement.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Withdraw');
      return Boolean(button && !button.disabled);
    }, { timeout: 15000 });
    const withdrew = await session.page.evaluate(() => {
      const heading = [...document.querySelectorAll('h3')].find((item) => item.textContent.trim() === 'Withdraw');
      const button = [...heading.parentElement.parentElement.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Withdraw');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    });
    if (!withdrew) throw new Error('Withdraw was not clickable');
    await expectText(session.page, 'Transaction failed.');
    const after = await pageText(session.page);
    if (after.includes(rejected)) throw new Error('the rejection stayed on screen after a new action');
    const failedCopies = after.split('Transaction failed.').length - 1;
    if (failedCopies !== 1) throw new Error(`failure was shown ${failedCopies} times`);
    const refused = await session.page.evaluate(() => window.__veriyieldMock.refused);
    if (!refused.includes('eth_sendTransaction')) throw new Error(`wallet was not asked to refuse a send: ${refused.join(', ')}`);
    if (refused.some((method) => method === 'personal_sign' || String(method).startsWith('eth_signTypedData'))) {
      throw new Error(`wallet was asked to sign: ${refused.join(', ')}`);
    }
  } finally {
    await session.close();
  }
});

async function portfolioHeadlineText(page) {
  return page.evaluate(() => {
    const heading = [...document.querySelectorAll('h2')].find((node) => node.textContent.trim() === 'Portfolio');
    const line = heading?.parentElement?.querySelector('p');
    return (line?.innerText || '').replace(/\s+/g, ' ').trim();
  });
}

async function standaloneActions(page) {
  return page.$$eval('button.px-8', (nodes) => nodes
    .map((node) => node.textContent.trim())
    .filter((text) => text === 'Deposit' || text === 'Withdraw'));
}

async function assertNoStandaloneActions(page, where) {
  const standalone = await standaloneActions(page);
  if (standalone.length !== 0) {
    throw new Error(`${where} shows the standalone Deposit/Withdraw buttons: ${JSON.stringify(standalone)}`);
  }
  const text = await pageText(page);
  if (text.includes('no vault is deployed here')) throw new Error(`${where} still has the simulated deposit form`);
}

async function guardrailsCardText(page) {
  return page.evaluate(() => {
    const heading = [...document.querySelectorAll('h2')].find((node) => node.textContent.includes('Guardrails (on-chain)'));
    return (heading?.parentElement?.innerText || '').replace(/\s+/g, ' ').trim();
  });
}

test('portfolio shows the native balance and only deposit tokens the wallet holds', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.nativeWei = 0n;
    session.scenario.tokenBalances.set('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 2_500_000n);
    await goto(session.page, '/dashboard');
    await connect(session.page);
    await session.page.waitForFunction(() => {
      const heading = [...document.querySelectorAll('h2')].find((node) => node.textContent.trim() === 'Portfolio');
      const line = (heading?.parentElement?.querySelector('p')?.innerText || '').replace(/\s+/g, ' ').trim();
      const body = document.body.innerText || '';
      const usdcCopies = body.split('2.5000 USDC').length - 1;
      const leadsWithValue = line.startsWith('$') || line === '2.5000 USDC';
      return leadsWithValue && line !== '0 ETH' && body.includes('0 ETH') && usdcCopies === 1;
    }, { timeout: 20000 });
    const held = await pageText(session.page);
    if (held.includes('This wallet holds none of the listed deposit tokens')) {
      throw new Error('a wallet holding USDC was shown as empty');
    }
    const portfolioCard = await session.page.evaluate(() => {
      const heading = [...document.querySelectorAll('h2')].find((node) => node.textContent.trim() === 'Portfolio');
      return heading?.parentElement?.innerText || '';
    });
    if (portfolioCard.includes('$0.00')) {
      throw new Error('a zero native balance was priced at $0.00 under the portfolio headline');
    }

    await chooseChain(session.page, 137);
    await expectText(session.page, '0 POL');
    await expectText(session.page, 'This wallet holds none of the listed deposit tokens on this network.');
    const polygon = await portfolioHeadlineText(session.page);
    if (polygon !== '0 POL') throw new Error(`Polygon headline was ${JSON.stringify(polygon)}`);
    const cleared = await pageText(session.page);
    if (cleared.includes('2.5000 USDC')) throw new Error('Polygon still showed the Ethereum USDC balance');
    if (cleared.includes('MATIC') || cleared.includes('WMATIC')) throw new Error('Polygon used a MATIC name');
    await assertNoStandaloneActions(session.page, 'Polygon');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('switching chains updates tokens, the vault panel, and the checklist', { timeout: 120000 }, async () => {
  const session = await openSession();
  const markers = [
    { id: 8453, headline: '1.0000 ETH', asset: 'cbBTC', text: 'Aave V3 USDC supply rate (live)' },
    { id: 1, headline: '1.0000 ETH', asset: 'LINK', text: 'Aave V3 USDC supply rate (live)' },
    { id: 42161, headline: '1.0000 ETH', asset: 'ARB', text: 'Aave V3 USDC supply rate (live)' },
    { id: 10, headline: '1.0000 ETH', asset: 'OP', text: 'Aave V3 USDC supply rate (live)' },
    { id: 137, headline: '1.0000 POL', asset: 'WPOL', text: 'Aave V3 USDC supply rate (live)' },
    { id: 43114, headline: '1.0000 AVAX', asset: 'WAVAX', text: 'Aave V3 USDC supply rate (live)' },
    { id: 4663, headline: '1.0000 ETH', asset: 'USDG', text: 'Yield is not yet available on Robinhood Chain' },
    { id: 84532, headline: '1.0000 ETH', asset: 'vyUSDC-test', text: 'This wallet is on Base Sepolia.' },
  ];
  try {
    session.scenario.shares = 1_500_000n;
    session.scenario.shareValue = 1_500_000n;
    session.scenario.usdcBalance = 2_000_000n;
    fundFaucet(session.scenario);
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Your vault shares: 1.5 vyUSDC-test.');
    await expectText(session.page, '1.5000 vyUSDC-test');
    await expectText(session.page, 'Sample chart (Preview)');
    for (const marker of markers) {
      await chooseChain(session.page, marker.id);
      const hex = `0x${marker.id.toString(16)}`;
      await session.page.waitForFunction(
        (expected) => window.__veriyieldMock.chainId === expected,
        { timeout: 15000 },
        hex,
      );
      await expectText(session.page, marker.headline);
      await expectText(session.page, marker.text);
      await expectText(session.page, 'Sample chart (Preview)');
      const headline = await portfolioHeadlineText(session.page);
      if (headline !== marker.headline) throw new Error(`chain ${marker.id} headline was ${JSON.stringify(headline)}`);
      const body = await pageText(session.page);
      if (body.includes('EVM Chains')) throw new Error(`chain ${marker.id} introduced EVM Chains wording`);
      if (marker.id === 84532) {
        if (body.includes('Target ~8.4% APY')) throw new Error('Base Sepolia showed the mainnet preview APY');
        if (!body.includes('1.5000 vyUSDC-test')) throw new Error('Base Sepolia dropped the vault share balance');
        if (body.includes('USDG')) throw new Error('Base Sepolia still listed USDG');
      } else if (body.includes('Your vault shares: 1.5 vyUSDC-test.') || body.includes('1.5000 vyUSDC-test')) {
        throw new Error(`chain ${marker.id} kept a Base Sepolia share balance`);
      }
      if (body.includes('This wallet is on Base Sepolia.') && marker.id !== 84532) {
        throw new Error(`chain ${marker.id} still said the wallet was on Base Sepolia`);
      }
      // The Testnet vault panel is the only Deposit and Withdraw on every chain.
      await assertNoStandaloneActions(session.page, `chain ${marker.id}`);
      const guardrailsText = await guardrailsCardText(session.page);
      if (!guardrailsText.includes('Strategy cap: 100% of vault assets (now about 0 USDC) · hard max 40,000 USDC')) {
        throw new Error(`chain ${marker.id} guardrails card was ${JSON.stringify(guardrailsText)}`);
      }
    }
    const chainButtons = await session.page.$$eval('[data-testid="rk-chain-button"]', (nodes) => nodes.length);
    if (chainButtons !== 1) throw new Error(`expected one chain button, saw ${chainButtons}`);
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('vault buttons explain disconnected, wrong network, and a zero USDC balance', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await expectText(session.page, 'Connect a wallet, then choose Base Sepolia');
    await typeAmount(session.page, 'USDC amount', '1');
    await session.page.waitForFunction(() => {
      const input = document.querySelector('input[placeholder="USDC amount"]');
      return input && input.value === '1' && !document.body.innerText.includes('Vault limit is still loading.');
    }, { timeout: 10000 });
    const disconnected = await vaultButtons(session.page, 'Deposit');
    if (!disconnected?.[0]?.disabled) throw new Error(`disconnected deposit was ${JSON.stringify(disconnected)}`);

    await connect(session.page);
    await expectText(session.page, 'Choose Base Sepolia in the network menu');
    await typeAmount(session.page, 'USDC amount', '1');
    await session.page.waitForFunction(() => !document.body.innerText.includes('Vault limit is still loading.'), { timeout: 10000 });
    const wrong = await vaultButtons(session.page, 'Deposit');
    if (!wrong?.[0]?.disabled || wrong[0].text !== 'Deposit') {
      throw new Error(`wrong-network deposit was ${JSON.stringify(wrong)}`);
    }

    await session.page.evaluate(() => { window.__veriyieldMock.chainId = '0x1'; });
    session.scenario.usdcBalance = 0n;
    session.scenario.allowance = 0n;
    session.scenario.shares = 0n;
    session.scenario.maxDeposit = 100_000_000n;
    session.scenario.maxWithdraw = 0n;
    session.scenario.maxRedeem = 0n;
    await chooseChain(session.page, 84532);
    await expectText(session.page, 'Your vault shares: 0');
    await expectText(session.page, 'Wallet USDC (Base Sepolia): 0 USDC');
    await replaceAmount(session.page, 'USDC amount', '1');
    await expectText(session.page, 'Amount is above your balance.');
    const deposit = await vaultButtons(session.page, 'Deposit');
    if (!deposit || deposit[0].text !== 'Deposit' || !deposit[0].disabled) {
      throw new Error(`zero-balance deposit was ${JSON.stringify(deposit)}`);
    }
    await setWithdrawMode(session.page, 'shares');
    await replaceAmount(session.page, 'Shares', '1');
    await expectText(session.page, 'No vault shares yet.');
    const redeem = await vaultButtons(session.page, 'Redeem');
    if (!redeem || redeem.some((button) => !button.disabled)) {
      throw new Error(`zero-share redeem was ${JSON.stringify(redeem)}`);
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('the dashboard header scrolls away on a phone', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await session.page.setViewport({ width: 390, height: 844 });
    await goto(session.page, '/dashboard');
    await expectText(session.page, 'Connect a wallet');
    await expectText(session.page, 'Solana Dashboard');
    await session.page.waitForSelector('[data-testid="rk-connect-button"]', { visible: true, timeout: 20000 });
    const connectButtons = await session.page.$$('[data-testid="rk-connect-button"]');
    if (connectButtons.length !== 1) throw new Error(`expected one connect button, saw ${connectButtons.length}`);
    await session.page.evaluate(() => window.scrollTo(0, 700));
    const top = await session.page.$eval('header', (node) => node.getBoundingClientRect().top);
    if (top >= 0) throw new Error(`header stayed on screen at ${top}px`);
    const overflow = await session.page.evaluate(() => {
      const view = document.documentElement.clientWidth;
      return [...document.querySelectorAll('main *')].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && (rect.right > view + 1 || rect.left < -1);
      }).slice(0, 5).map((node) => `${node.tagName} ${(node.textContent || '').trim().slice(0, 48)}`);
    });
    if (overflow.length) throw new Error(`phone layout overflowed: ${overflow.join(' | ')}`);
    await expectText(session.page, 'Sample chart (Preview)');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Guardrails (on-chain) card replaces the browser-only risk preview', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/dashboard');
    await session.page.evaluate(() => {
      window.sessionStorage.setItem('veriyield.guardrails.v1', '{"risk":"Aggressive","maxExposure":"90"}');
    });
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Guardrails (on-chain)');
    await expectText(session.page, 'Strategy cap: 100% of vault assets (now about 0 USDC) · hard max 40,000 USDC');
    await expectText(session.page, 'Idle floor:');
    await expectText(session.page, 'Epoch move cap');
    await expectText(session.page, 'Deposit cap');
    const text = await pageText(session.page);
    for (const gone of ['Risk Profile', 'Adjust Guardrails', 'Max exposure', 'Preview limit (browser only']) {
      if (text.includes(gone)) throw new Error('the browser-only risk preview is still shown: ' + gone);
    }
    const card = await session.page.evaluate(() => {
      const heading = [...document.querySelectorAll('h2')].find((node) => node.textContent.includes('Guardrails (on-chain)'));
      const root = heading?.parentElement;
      return {
        text: root?.innerText || '',
        controls: root ? root.querySelectorAll('button:not([aria-label^="What does"]), select, input').length : -1,
        tips: root ? root.querySelectorAll('button[aria-label^="What does"]').length : -1,
      };
    });
    if (card.controls !== 0) throw new Error('the guardrails card is not read-only: ' + card.controls + ' controls');
    if (card.tips !== 5) throw new Error('expected one tip per guardrail row, saw ' + card.tips);
    if (!card.text.includes('Whole vault (all depositors): Invested: 0% (0 USDC in strategy · 0 USDC idle)')) throw new Error('whole-vault invested line missing: ' + card.text);
    if (/Aggressive|90%/.test(card.text)) throw new Error('a stale browser preview value leaked into the card: ' + card.text);
    const stale = await session.page.evaluate(() => window.sessionStorage.getItem('veriyield.guardrails.v1'));
    if (stale !== null) throw new Error('stale guardrail preview state was not cleared: ' + stale);
    const networks = await pageText(session.page);
    if (networks.includes('EVM Chains')) throw new Error('guardrails introduced EVM Chains wording');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Base Sepolia charts price per share when the window is at least 12 hours', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.chainHead = 20_000_000n;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Vault price per share');
    await expectText(session.page, 'Vault return (30 days): 0.00%');
    await expectText(session.page, 'Aave V3 USDC supply rate (live)');
    const text = await pageText(session.page);
    if (text.includes('Sample chart (Preview)')) throw new Error('a real price series still showed the sample chart');
    if (text.includes('Target ~8.4% APY')) throw new Error('the chart still names the old APY target');
    if (text.includes('EVM Chains')) throw new Error('chain list introduced EVM Chains wording');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a keeper found in AllocatorSet logs is named without claiming a schedule', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.keeperAddress = '0x1111111111111111111111111111111111111111';
    session.scenario.strategyLastMove = 0n;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Keeper 0x11…11 is registered as an allocator. No guarded strategy move yet.');
    await expectText(session.page, 'Allocator not registered.');
    const text = await pageText(session.page);
    if (text.includes('No automated keeper is registered')) throw new Error('a granted keeper was reported missing');
    if (text.includes('schedule')) throw new Error('the keeper line claimed a schedule');
    if (/\bActive\b/.test(text)) throw new Error('the keeper line labeled the agent Active');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Base Sepolia shows the wallet position, deposit room, feed age, and no realized APY', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.shares = 1_500_000n;
    session.scenario.shareValue = 1_500_000n;
    session.scenario.maxWithdraw = 10_000_000n;
    session.scenario.maxDeposit = 997_490_000_000n;
    session.scenario.usdcBalance = 2_000_000n;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Your vault shares: 1.5');
    await expectText(session.page, 'Assets: 1.5 USDC');
    await expectText(session.page, 'Max withdraw: 10 USDC');
    await expectText(session.page, 'Hook cap 1,000,000,000 USDC · remaining room 997,490 USDC');
    await expectText(session.page, 'Fresh. Stale after 25 hours.');
    const fresh = await pageText(session.page);
    if (!/USDC\/USD updated (less than a minute|1 minute) ago · Fresh\./.test(fresh)) {
      throw new Error('a fresh USDC/USD round did not show its age');
    }
    await expectText(session.page, 'Vault APY: unavailable.');
    await expectText(session.page, 'CRE Verified: Preview, not live');
    await expectText(session.page, '"Chainlink Secured" is preview only');
    const text = await pageText(session.page);
    if (text.includes('Target ~8.4% APY')) throw new Error('the sample chart was presented as the vault APY');
    if (/\bActive\b/.test(text)) throw new Error('this pass labeled the agent Active');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a keeper lastMove is shown as an age', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.keeperAddress = '0x1111111111111111111111111111111111111111';
    session.scenario.strategyLastMove = BigInt(Math.floor(Date.now() / 1000) - 7200);
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'Keeper 0x11…11 is registered as an allocator. Last guarded strategy move 2 hours ago.');
    const text = await pageText(session.page);
    if (text.includes('No guarded strategy move yet')) throw new Error('a recorded strategy lastMove was described as no move');
    if (text.includes('has not moved funds')) throw new Error('the card still attributes the move to the keeper');
    if (text.includes('schedule')) throw new Error('the keeper line claimed a schedule');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('a Chainlink round older than 25 hours is marked stale', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    session.scenario.feedAgeSeconds = 90_001;
    await goto(session.page, '/dashboard');
    await connect(session.page, { chainId: '0x14a34' });
    await expectText(session.page, 'USDC/USD stale');
    await expectText(session.page, 'USDC/USD updated 1 day ago · Stale. Stale after 25 hours.');
    const text = await pageText(session.page);
    if (text.includes('USDC/USD updated 1 day ago · Fresh')) {
      throw new Error('a 25 hour old round was still fresh');
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Solana vault shows not deployed yet on desktop and iPhone', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/solana');
    await expectText(session.page, 'USDC vault');
    await expectText(session.page, 'Not deployed yet');
    await expectText(session.page, 'Preview waits until the vault is deployed.');
    await session.page.setViewport({ width: 390, height: 844 });
    await goto(session.page, '/solana');
    await expectText(session.page, 'Not deployed yet');
    const overflow = await session.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    if (overflow) throw new Error('Solana vault view overflowed the iPhone viewport');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Solana shows Coming soon on disabled deposit and withdraw', { timeout: 60000 }, async () => {
  const session = await openSession();
  try {
    await goto(session.page, '/solana');
    await expectText(session.page, 'Coming soon');
    await expectText(session.page, 'Deposit, withdraw, borrow, and repay stay off.');
    await expectText(session.page, 'Preview (simulation only)');
    await expectText(session.page, 'Nothing is signed or sent.');
    await expectText(session.page, 'Kamino Lend positions');
    await expectText(session.page, 'Connect a wallet to see Kamino Lend positions.');
    const signButtons = await session.page.$$eval('button', (nodes) => nodes
      .map((node) => node.textContent.trim())
      .filter((label) => /^(Sign|Send|Confirm)$/i.test(label)));
    if (signButtons.length) throw new Error(`Solana page showed a sign or send button: ${JSON.stringify(signButtons)}`);
    await expectText(session.page, 'USD Coin');
    await expectText(session.page, 'Jito Staked SOL');
    await expectText(session.page, 'Jupiter');
    const solanaText = await pageText(session.page);
    if (solanaText.includes('MATIC')) throw new Error('Solana token list included MATIC');
    // The button is server-rendered before React attaches its click handler.
    // Wait for hydration of this button, including when checking the live site.
    await session.page.waitForFunction(() => {
      const button = [...document.querySelectorAll('button')].find(
        (node) => node.textContent.trim() === 'Connect Solana wallet',
      );
      if (!button || button.disabled) return false;
      return Object.keys(button).some((key) =>
        key.startsWith('__reactProps') && typeof button[key]?.onClick === 'function',
      );
    }, { timeout: 20000 });
    await session.page.$$eval('button', (nodes) => {
      const button = nodes.find((node) => node.textContent.trim() === 'Connect Solana wallet');
      if (!button) throw new Error('Connect Solana wallet button missing');
      button.click();
    });
    await expectText(session.page, 'Connect Solana wallet');
    await expectText(session.page, 'Install Phantom');
    await expectText(session.page, 'Install Solflare');
    const pickerText = await pageText(session.page);
    if (pickerText.includes('Use Installed Wallet')) {
      throw new Error('Desktop Solana picker listed Mobile Wallet Adapter');
    }
    const buttons = await session.page.$$eval('button', (nodes) => nodes
      .filter((node) => node.textContent.trim() === 'Coming soon')
      .map((node) => ({ disabled: node.disabled })));
    if (buttons.length !== 4 || buttons.some((button) => !button.disabled)) {
      throw new Error(`Coming soon buttons were ${JSON.stringify(buttons)}`);
    }
    const calls = await session.page.evaluate(() => (window.__veriyieldMock?.calls || []).map((call) => call.method));
    if (calls.includes('eth_requestAccounts')) throw new Error('Solana page requested an EVM account');
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

// PR #171: unhealthy USDC/USD states and a paused hook stay visible in the main view,
// not only inside a collapsed Details section.
async function cardLines(page, heading) {
  return page.evaluate((title) => {
    const h2 = [...document.querySelectorAll('h2')].find((node) => node.textContent.trim() === title);
    const card = h2?.parentElement;
    if (!card) return null;
    const lines = [...card.querySelectorAll('p')];
    return {
      main: lines.filter((p) => !p.closest('details')).map((p) => p.textContent.trim()),
      details: lines.filter((p) => p.closest('details')).map((p) => p.textContent.trim()),
    };
  }, heading);
}

async function openSepolia(setup) {
  const session = await openSession();
  setup(session.scenario);
  await session.page.setViewport({ width: 390, height: 844 });
  await goto(session.page, '/dashboard');
  await connect(session.page, { chainId: '0x14a34' });
  return session;
}

for (const [name, setup, expected] of [
  ['loading', (scenario) => { scenario.holdReads = true; }, 'USDC/USD …'],
  ['off-peg', (scenario) => { scenario.usdcAnswer = 105_000_000n; }, 'USDC/USD $1.05 (outside 2% band)'],
  ['unavailable', (scenario) => { scenario.failCalls = true; }, 'USDC/USD unavailable'],
  ['stale', (scenario) => { scenario.feedAgeSeconds = 90_001; }, 'USDC/USD stale'],
]) {
  test('SI Agent card keeps the ' + name + ' USDC/USD line in the main view (M7)', { timeout: 60000 }, async () => {
    const session = await openSepolia(setup);
    try {
      await session.page.waitForFunction((text) => {
        const h2 = [...document.querySelectorAll('h2')].find((node) => node.textContent.trim() === 'SI Agent');
        return Boolean(h2 && h2.parentElement.textContent.includes(text));
      }, { timeout: 20000 }, expected);
      const card = await cardLines(session.page, 'SI Agent');
      if (!card.main.some((line) => line.startsWith(expected))) {
        throw new Error('SI Agent main view did not show "' + expected + '": ' + JSON.stringify(card));
      }
      const vault = await cardLines(session.page, 'Vault');
      if (!vault.main.some((line) => line.startsWith('USDC/USD'))) {
        throw new Error('Vault main view hid the ' + name + ' USDC/USD line: ' + JSON.stringify(vault));
      }
      await assertNeverSigned(session);
    } finally {
      await session.close();
    }
  });
}

test('SI Agent card keeps its healthy USDC/USD repeat inside collapsed Details', { timeout: 60000 }, async () => {
  const session = await openSepolia(() => {});
  try {
    await expectText(session.page, 'USDC/USD $1.00');
    await session.page.waitForFunction(() => {
      const h2 = [...document.querySelectorAll('h2')].find((node) => node.textContent.trim() === 'SI Agent');
      return Boolean(h2 && h2.parentElement.textContent.includes('Chainlink feed'));
    }, { timeout: 20000 });
    const card = await cardLines(session.page, 'SI Agent');
    if (card.main.some((line) => line.includes('USDC/USD'))) {
      throw new Error('SI Agent main view repeated the healthy USDC/USD price: ' + JSON.stringify(card));
    }
    if (!card.details.some((line) => line.includes('USDC/USD $1.00'))) {
      throw new Error('SI Agent Details did not keep the USDC/USD line: ' + JSON.stringify(card));
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Vault card shows the pause warning in the main view when deposits are not unpaused (M5)', { timeout: 60000 }, async () => {
  const session = await openSepolia((scenario) => { scenario.launchUnpaused = false; });
  try {
    await expectText(session.page, 'deposits not unpaused');
    const vault = await cardLines(session.page, 'Vault');
    if (!vault.main.some((line) => line.startsWith('Hook cap ') && line.includes('deposits not unpaused'))) {
      throw new Error('Vault main view did not show the pause warning: ' + JSON.stringify(vault));
    }
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }
});

test('Guardrails card reads the Base Sepolia testnet while disconnected, and says so honestly when reads fail', { timeout: 90000 }, async () => {
  const session = await openSession();
  try {
    await session.page.setViewport({ width: 390, height: 844 });
    await goto(session.page, '/dashboard');
    await expectText(session.page, 'Strategy cap: 100% of vault assets (now about 0 USDC) · hard max 40,000 USDC');
    const card = await guardrailsCardText(session.page);
    if (!card.includes('Base Sepolia testnet')) throw new Error('disconnected guardrails were not labeled Base Sepolia testnet: ' + card);
    if (card.includes('Preview: on-chain guardrails')) throw new Error('disconnected guardrails card was blank: ' + card);
    await assertNoStandaloneActions(session.page, 'disconnected dashboard');
    const tabs = await session.page.$$eval('[aria-label="Vault action"] button', (nodes) => nodes.map((node) => node.textContent.trim()));
    if (tabs.join(',') !== 'Deposit,Withdraw') throw new Error('Testnet vault tabs were ' + JSON.stringify(tabs));
    await assertNeverSigned(session);
  } finally {
    await session.close();
  }

  const failing = await openSession();
  try {
    failing.scenario.failCalls = true;
    await goto(failing.page, '/dashboard');
    await expectText(failing.page, 'Vault limits could not be read.');
    const card = await guardrailsCardText(failing.page);
    if (/100%|80%|1,000,000 USDC/.test(card)) throw new Error('failed guardrail reads showed values: ' + card);
    await assertNeverSigned(failing);
  } finally {
    await failing.close();
  }
});

test('Guardrails and vault fee copy follow the chain: 100%/0% after the Dec 31 setParams', { timeout: 90000 }, async () => {
  const today = await openSession();
  try {
    await today.page.setViewport({ width: 390, height: 844 });
    await goto(today.page, '/dashboard');
    await expectText(today.page, 'Strategy cap: 100% of vault assets (now about 0 USDC) · hard max 40,000 USDC');
    await expectText(today.page, 'Idle floor: 0% (no minimum idle required)');
    await expectText(today.page, 'Fees: 0% (testnet)');
    await assertNeverSigned(today);
  } finally {
    await today.close();
  }

  const after = await openSession();
  try {
    after.scenario.strategyCapBps = 10_000n;
    after.scenario.minIdleBps = 0n;
    after.scenario.totalAssets = 3_000_000_000n;
    after.scenario.totalDebt = 3_000_000_000n;
    after.scenario.totalIdle = 0n;
    await after.page.setViewport({ width: 390, height: 844 });
    await goto(after.page, '/dashboard');
    await expectText(after.page, 'Strategy cap: 100% of vault assets (now about 3,000 USDC) · hard max 40,000 USDC');
    await expectText(after.page, 'Idle floor: 0% (no minimum idle required)');
    await expectText(after.page, 'Invested: 100% (3,000 USDC in strategy · 0 USDC idle)');
    await expectText(after.page, 'Fees: 0% (testnet)');
    const card = await guardrailsCardText(after.page);
    if (/80%|20%/.test(card)) throw new Error('100%/0% guard still showed old 80/20 copy: ' + card);
    await assertNeverSigned(after);
  } finally {
    await after.close();
  }
});


const E2E_AGENT_TX = '0xe79792f50dcbe7b720b68de654fd7f0a12a63147efc83a99b20ee476d5432c09';

function simulationAgentActivityFixture() {
  const nowIso = new Date().toISOString();
  return {
    ok: true,
    schema: 'veriyield.agent-activity/v1',
    updatedAt: nowIso,
    stale: false,
    persisted: false,
    notice: 'Current decisions computed at read time, not a persisted audit history.',
    read: {
      chainId: 84532,
      vault: '0xf12bbafe6c26c402af2c056080bf2bd682e040d0',
      sentinelTier: 'WATCH',
    },
    entries: [
      {
        agentId: 'agent-1-sentinel',
        mode: 'simulation',
        chainId: 84532,
        txHash: null,
        timestamp: Date.now(),
        title: 'Sentinel risk tier WATCH',
        decision: { code: 'TIER_WATCH', sent: false },
      },
      {
        agentId: 'agent-2-keeper',
        mode: 'simulation',
        chainId: 84532,
        txHash: null,
        timestamp: Date.now(),
        title: 'Keeper: reportStrategy not sent (TOO_SOON)',
        decision: { code: 'TOO_SOON', sent: false },
      },
      {
        agentId: 'agent-3b-rebalancer',
        mode: 'simulation',
        chainId: 84532,
        txHash: null,
        timestamp: Date.now(),
        title: 'Rebalancer execute holds (NO_ALLOCATION_PROPOSAL)',
        decision: { code: 'NO_ALLOCATION_PROPOSAL', sent: false },
      },
    ],
  };
}

function liveAgentActivityFixture() {
  const now = Date.now();
  const ago = (ms) => new Date(now - ms).toISOString();
  return {
    ok: true,
    schema: 'veriyield.agent-activity/v1',
    updatedAt: ago(15_000),
    stale: false,
    persisted: true,
    chainId: 84532,
    vault: '0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2',
    agents: [
      {
        agentId: 'agent-1-sentinel',
        chainId: 84532,
        status: 'live',
        heartbeat: ago(60_000),
        actions: [{ type: 'monitor_check', time: ago(60_000), chainId: 84532, txHash: null }],
        limits: { maxDepegBps: 200, maxFeedAgeSeconds: 90000 },
      },
      {
        agentId: 'agent-2-keeper',
        chainId: 84532,
        status: 'live',
        heartbeat: ago(120_000),
        actions: [{ type: 'poke (report + allocate)', time: ago(300_000), chainId: 84532, txHash: E2E_AGENT_TX }],
        limits: { reportIntervalSeconds: 43200, epochMoveBps: 2500 },
      },
      {
        agentId: 'agent-3b-rebalancer',
        chainId: 84532,
        status: 'paused',
        heartbeat: ago(180_000),
        actions: [{ type: 'setTargetDebt', time: ago(600_000), chainId: 84532, txHash: E2E_AGENT_TX }],
        limits: { maxDeltaBps: 2500, minIdleBps: 0 },
      },
      {
        agentId: 'agent-4-trading',
        chainId: 84532,
        status: 'live',
        heartbeat: ago(45_000),
        actions: [{ type: 'executeTrade', time: ago(240_000), chainId: 84532, txHash: E2E_AGENT_TX }],
        limits: { maxTradeUsdc: 500, maxDrawdownPct: 3 },
      },
    ],
    trading: {
      pnl: {
        daily: {
          pnlUsdc: '14.25',
          pnlPct: '0.48',
          maxDrawdownPct: '0.35',
          periodStart: ago(86_400_000),
          periodEnd: ago(15_000),
          markPrice: '1550.25',
          markSource: {
            feed: '0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1',
            roundTime: ago(45_000),
          },
          markAge: 45,
          shadowMainnetPnlUsdc: '13.80',
          shadowMainnetPnlPct: '0.46',
        },
        sinceStart: {
          pnlUsdc: '42.10',
          pnlPct: '1.40',
          maxDrawdownPct: '0.90',
          periodStart: ago(4 * 86_400_000),
          periodEnd: ago(15_000),
          markPrice: '1550.25',
          markSource: {
            feed: '0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1',
            roundTime: ago(45_000),
          },
          markAge: 45,
          shadowMainnetPnlUsdc: '39.50',
          shadowMainnetPnlPct: '1.32',
        },
      },
    },
  };
}

function fallbackChainStatusFixture() {
  return {
    ok: true,
    schema: 'veriyield.chain-status/v1',
    source: 'fallback-base-sepolia',
    updatedAt: new Date().toISOString(),
    stale: false,
    chains: [
      {
        type: 'evm',
        chainId: 84532,
        name: 'Base Sepolia',
        version: 'v1',
        manifestStatus: 'deployed',
        vault: '0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2',
        explorer: 'https://sepolia.basescan.org',
        displayStatus: 'live',
        label: 'Live',
        liveReadOk: true,
      },
    ],
  };
}

function indexChainStatusFixture() {
  return {
    ok: true,
    schema: 'veriyield.chain-status/v1',
    source: 'index',
    updatedAt: new Date().toISOString(),
    stale: false,
    chains: [
      {
        type: 'evm',
        chainId: 84532,
        name: 'Base Sepolia',
        version: 'v1',
        manifestStatus: 'deployed',
        vault: '0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2',
        explorer: 'https://sepolia.basescan.org',
        displayStatus: 'live',
        label: 'Live',
        liveReadOk: true,
      },
      {
        type: 'evm',
        chainId: 421614,
        name: 'Arbitrum Sepolia',
        version: 'v2',
        manifestStatus: 'planned',
        vault: null,
        explorer: 'https://sepolia.arbiscan.io',
        displayStatus: 'coming_soon',
        label: 'Coming soon',
        liveReadOk: false,
      },
      {
        type: 'evm',
        chainId: 80002,
        name: 'Polygon Amoy',
        version: 'v1',
        manifestStatus: 'retired',
        vault: '0x6666666666666666666666666666666666666666',
        explorer: 'https://amoy.polygonscan.com',
        displayStatus: 'retired',
        label: 'Retired',
        liveReadOk: false,
      },
      {
        type: 'svm',
        chainId: 'solana-mainnet',
        name: 'Solana',
        version: 'kamino',
        manifestStatus: 'deployed',
        vault: null,
        explorer: 'https://solscan.io',
        displayStatus: 'solana_separate',
        label: 'Solana dashboard',
        liveReadOk: false,
      },
    ],
  };
}

test('Agent status cards and Network Availability render honestly for simulation and live fixtures at 390x844', { timeout: 90000 }, async () => {
  const sim = await openSession();
  try {
    await sim.page.setViewport({ width: 390, height: 844 });
    await goto(sim.page, '/dashboard');
    await expectText(sim.page, 'Simulation only');
    const simBadges = await sim.page.$$eval('[data-testid^="agent-badge-"]', (nodes) => nodes.map((n) => n.textContent.trim()));
    if (simBadges.length !== 4 || simBadges.some((b) => b !== 'Simulation only')) {
      throw new Error('Simulation badges were not all Simulation only: ' + JSON.stringify(simBadges));
    }
    await expectText(sim.page, 'Network Availability');
    const chainButtons = await sim.page.$$eval('[data-testid="chain-status-section"] button', (nodes) => nodes.length);
    if (chainButtons !== 0) throw new Error('Chain status list rendered interactive buttons: ' + chainButtons);
    const overflow = await sim.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    if (overflow) throw new Error('Horizontal overflow in simulation view at 390x844');
    await assertNeverSigned(sim);
  } finally {
    await sim.close();
  }

  const live = await openSession();
  try {
    live.scenario.agentActivityMode = 'live';
    live.scenario.chainStatusMode = 'index';
    await live.page.setViewport({ width: 390, height: 844 });
    await goto(live.page, '/dashboard');
    await expectText(live.page, 'Live (read-only)');
    await expectText(live.page, '+$14.25');
    await expectText(live.page, '+$42.10');
    await expectText(live.page, 'Shadow mainnet (simulated)');
    await expectText(live.page, 'Arbitrum Sepolia');
    await expectText(live.page, 'Coming soon');
    await expectText(live.page, 'Retired');
    const txHref = await live.page.$eval('[data-testid="agent-card-keeper"] a', (a) => a.getAttribute('href'));
    if (txHref !== `https://sepolia.basescan.org/tx/${E2E_AGENT_TX}`) {
      throw new Error('Unexpected Keeper tx link: ' + txHref);
    }
    const overflow = await live.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    if (overflow) throw new Error('Horizontal overflow in live view at 390x844');
    await assertNeverSigned(live);
  } finally {
    await live.close();
  }
});


test('Beta disclaimer follows the auto default: shown when disconnected, hidden on Base Sepolia', { timeout: 90000 }, async () => {
  const disconnected = await openSession();
  try {
    await disconnected.page.setViewport({ width: 390, height: 844 });
    await goto(disconnected.page, '/dashboard');
    await expectText(disconnected.page, 'Beta: use at your own risk');
    const overflow = await disconnected.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    if (overflow) throw new Error('Horizontal overflow with beta banner at 390x844');
    await assertNeverSigned(disconnected);
  } finally {
    await disconnected.close();
  }

  const sepolia = await openSepolia(() => {});
  try {
    await sepolia.page.waitForFunction(() => !document.querySelector('[data-testid="beta-disclaimer-banner"]'), { timeout: 15000 });
    const ack = await sepolia.page.$('[data-testid="beta-deposit-ack"]');
    if (ack) throw new Error('Testnet deposit showed the beta acknowledgement under auto');
    await assertNeverSigned(sepolia);
  } finally {
    await sepolia.close();
  }
});
