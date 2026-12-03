/**
 * Headless first-run check against a production server.
 *
 *   NEXT_PUBLIC_WC_PROJECT_ID=placeholder npm run build && npm start
 *   node tests/e2e/first-run-flow.mjs
 *
 * The injected provider refuses eth_sendTransaction and personal_sign.
 * Vault reads are answered locally from contracts/deployments/base-sepolia.json.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  getAddress,
  multicall3Abi,
  toFunctionSelector,
} from 'viem';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || '/opt/cursor/artifacts';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const ADDRESS = getAddress('0x1234567890abcdef1234567890abcdef123456ab');
const SHORT = `${ADDRESS.slice(0, 4)}…${ADDRESS.slice(-2)}`;
const manifest = JSON.parse(readFileSync(new URL('../../contracts/deployments/base-sepolia.json', import.meta.url), 'utf8'));
const USDC = manifest.usdc.toLowerCase();
const VAULT = manifest.vault.toLowerCase();
const BALANCE_OF = toFunctionSelector('function balanceOf(address) view returns (uint256)');
const ALLOWANCE = toFunctionSelector('function allowance(address,address) view returns (uint256)');

const balances = { usdc: 0n, allowance: 0n, shares: 0n };

function uintWord(value) {
  return encodeAbiParameters([{ type: 'uint256' }], [value]);
}

function answerCall(target, data) {
  const to = String(target || '').toLowerCase();
  const selector = String(data || '').slice(0, 10).toLowerCase();
  if (to === USDC && selector === BALANCE_OF) return balances.usdc;
  if (to === USDC && selector === ALLOWANCE) return balances.allowance;
  if (to === VAULT && selector === BALANCE_OF) return balances.shares;
  return 0n;
}

function answerEthCall(params) {
  const tx = params?.[0] || {};
  const data = tx.data || '0x';
  try {
    const decoded = decodeFunctionData({ abi: multicall3Abi, data });
    if (decoded.functionName === 'aggregate3') {
      const results = decoded.args[0].map((call) => ({
        success: true,
        returnData: uintWord(answerCall(call.target, call.callData)),
      }));
      return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: results });
    }
  } catch {
    // A direct contract call, not a multicall.
  }
  return uintWord(answerCall(tx.to, data));
}

function rpcResponse(request) {
  const { id, method, params } = request;
  if (method === 'eth_chainId') return { jsonrpc: '2.0', id, result: '0x1' };
  if (method === 'eth_blockNumber') return { jsonrpc: '2.0', id, result: '0x10' };
  if (method === 'eth_getBalance' || method === 'eth_gasPrice' || method === 'eth_maxPriorityFeePerGas') {
    return { jsonrpc: '2.0', id, result: '0x0' };
  }
  if (method === 'eth_estimateGas' || method === 'eth_getTransactionCount') {
    return { jsonrpc: '2.0', id, result: '0x1' };
  }
  if (method === 'eth_getCode') return { jsonrpc: '2.0', id, result: '0x' };
  if (method === 'eth_getLogs') return { jsonrpc: '2.0', id, result: [] };
  if (method === 'eth_call') return { jsonrpc: '2.0', id, result: answerEthCall(params) };
  if (method === 'eth_getBlockByNumber' || method === 'eth_getBlockByHash') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        number: '0x10',
        timestamp: '0x65000000',
        hash: `0x${'11'.repeat(32)}`,
        parentHash: `0x${'22'.repeat(32)}`,
        baseFeePerGas: '0x1',
        gasLimit: '0x1c9c380',
        transactions: [],
      },
    };
  }
  return { jsonrpc: '2.0', id, result: '0x0' };
}

function installWallet(address) {
  const state = {
    address,
    chainId: '0x1',
    connected: false,
    mode: 'switch',
    calls: [],
    refused: [],
  };
  const saved = window.sessionStorage.getItem('veriyield.mock.wallet');
  if (saved) {
    const parsed = JSON.parse(saved);
    state.chainId = parsed.chainId || state.chainId;
    state.connected = Boolean(parsed.connected);
    state.mode = parsed.mode || state.mode;
  }
  const listeners = {};
  function persist() {
    window.sessionStorage.setItem('veriyield.mock.wallet', JSON.stringify({
      chainId: state.chainId,
      connected: state.connected,
      mode: state.mode,
    }));
  }
  function emit(event, arg) {
    for (const handler of listeners[event] || []) handler(arg);
  }
  const provider = {
    isMetaMask: true,
    isReady: true,
    _state: { isConnected: true },
    chainId: state.chainId,
    networkVersion: String(parseInt(state.chainId, 16)),
    selectedAddress: null,
    request: async ({ method, params }) => {
      state.calls.push({ method, params });
      if (method === 'eth_sendTransaction' || method === 'personal_sign' || method === 'eth_sign' || method.startsWith('eth_signTypedData')) {
        state.refused.push(method);
        const error = new Error('This check never signs or sends a transaction.');
        error.code = -32601;
        throw error;
      }
      if (method === 'eth_requestAccounts') {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        state.connected = true;
        provider.selectedAddress = state.address;
        provider.chainId = state.chainId;
        persist();
        emit('accountsChanged', [state.address]);
        return [state.address];
      }
      if (method === 'metamask_getProviderState') {
        return {
          isUnlocked: true,
          accounts: state.connected ? [state.address] : [],
          chainId: state.chainId,
          networkVersion: String(parseInt(state.chainId, 16)),
        };
      }
      if (method === 'wallet_getPermissions') {
        return state.connected ? [{ parentCapability: 'eth_accounts' }] : [];
      }
      if (method === 'eth_accounts') return state.connected ? [state.address] : [];
      if (method === 'eth_chainId') return state.chainId;
      if (method === 'net_version') return String(parseInt(state.chainId, 16));
      if (method === 'wallet_requestPermissions') {
        state.connected = true;
        persist();
        return [{ parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [state.address] }] }];
      }
      if (method === 'wallet_switchEthereumChain') {
        if (state.mode === 'hang') return new Promise(() => {});
        if (state.mode === 'reject') {
          const error = new Error('User rejected the request.');
          error.code = 4001;
          throw error;
        }
        if (state.mode === 'unknown' || state.mode === 'unknown-fail') {
          const error = new Error('Unrecognized chain');
          error.code = 4902;
          throw error;
        }
        state.chainId = params[0].chainId;
        provider.chainId = state.chainId;
        provider.networkVersion = String(parseInt(state.chainId, 16));
        persist();
        emit('chainChanged', state.chainId);
        return null;
      }
      if (method === 'wallet_addEthereumChain') {
        if (state.mode === 'unknown-fail') {
          const error = new Error('Unrecognized chain');
          error.code = 4902;
          throw error;
        }
        state.added = params[0];
        state.chainId = params[0].chainId;
        provider.chainId = state.chainId;
        provider.networkVersion = String(parseInt(state.chainId, 16));
        persist();
        emit('chainChanged', state.chainId);
        return null;
      }
      if (method === 'eth_call' || method === 'eth_getBalance' || method === 'eth_blockNumber') {
        if (method === 'eth_blockNumber') return '0x10';
        if (method === 'eth_getBalance') return '0x0';
        return '0x' + '0'.repeat(64);
      }
      return null;
    },
    on(event, handler) {
      (listeners[event] ||= []).push(handler);
    },
    removeListener(event, handler) {
      listeners[event] = (listeners[event] || []).filter((item) => item !== handler);
    },
    emit,
  };
  window.ethereum = provider;
  window.__veriyieldMock = state;
  const info = {
    uuid: '350670db-19fa-4704-a166-e52e178b59d2',
    name: 'MetaMask',
    icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
    rdns: 'io.metamask',
  };
  function announce() {
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info, provider } }));
  }
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
}

async function shot(page, name) {
  await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}.png` });
  console.log(`screenshot ${name}`);
}

async function textIncludes(page, value, timeout = 20000) {
  await page.waitForFunction((expected) => document.body.innerText.includes(expected), { timeout }, value);
}

async function openChainAndChooseSepolia(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.click('[data-testid="rk-chain-button"]');
  await page.waitForSelector('[data-testid="rk-chain-option-84532"]', { timeout: 10000 });
  const label = await page.$eval('[data-testid="rk-chain-option-84532"]', (node) => {
    node.scrollIntoView({ block: 'center' });
    return node.innerText;
  });
  if (!label.includes('Base Sepolia')) throw new Error(`chain option was ${JSON.stringify(label)}`);
  await page.$eval('[data-testid="rk-chain-option-84532"]', (node) => node.click());
}

async function connectWallet(page) {
  await page.click('[data-testid="rk-connect-button"]');
  const wallet = await page.waitForSelector('[data-testid="rk-wallet-option-metaMask"]', { timeout: 15000 });
  await wallet.click();
}

async function prepare(page, { connected = false, chainId = '0x1', mode = 'switch', width = 1280 } = {}) {
  await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(installWallet, ADDRESS);
  await page.goto(`${BASE_URL}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate((next) => {
    const state = window.__veriyieldMock;
    state.connected = next.connected;
    state.chainId = next.chainId;
    state.mode = next.mode;
    window.sessionStorage.setItem('veriyield.mock.wallet', JSON.stringify({
      chainId: state.chainId,
      connected: state.connected,
      mode: state.mode,
    }));
  }, { connected, chainId, mode });
  if (connected) {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  }
}

function attachRpc(page) {
  return page.setRequestInterception(true).then(() => {
    page.on('request', (request) => {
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
      const rpc = Array.isArray(body) ? body[0]?.jsonrpc === '2.0' : body?.jsonrpc === '2.0';
      if (!rpc) {
        request.continue().catch(() => {});
        return;
      }
      const payload = Array.isArray(body) ? body.map(rpcResponse) : rpcResponse(body);
      request.respond({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    });
  });
}

async function main() {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  globalThis.__page = page;
  page.on('pageerror', (error) => console.log('pageerror', error.message));
  await attachRpc(page);

  await prepare(page, { width: 1280 });
  await textIncludes(page, 'Connect a wallet');
  await textIncludes(page, '1. Now');
  const early = await page.evaluate(() => document.body.innerText);
  if (early.includes('Wallet connected')) throw new Error('checklist claimed a wallet before connect');
  if (!early.includes('To do') || early.includes('Later')) throw new Error('steps 3-6 still use Later');
  await shot(page, 'first-run-disconnected-1280');

  await connectWallet(page);
  await textIncludes(page, 'Connecting… check your wallet');
  await shot(page, 'first-run-connecting-1280');
  await textIncludes(page, 'Wallet connected');
  await textIncludes(page, SHORT);
  await textIncludes(page, '2. Now');
  await textIncludes(page, 'network dropdown at the top of the page');
  const connectedText = await page.evaluate(() => document.body.innerText);
  if (connectedText.includes('Switch to Base Sepolia')) throw new Error('an extra switch button is still on the page');
  await shot(page, 'first-run-connected-1280');

  await page.evaluate(() => { window.__veriyieldMock.mode = 'reject'; });
  await openChainAndChooseSepolia(page);
  await textIncludes(page, 'Switch cancelled.');
  const afterReject = await page.evaluate(() => ({
    chainId: window.__veriyieldMock.chainId,
    added: window.__veriyieldMock.calls.filter((call) => call.method === 'wallet_addEthereumChain').length,
    text: document.body.innerText,
  }));
  if (afterReject.chainId !== '0x1') throw new Error(`rejection changed chain to ${afterReject.chainId}`);
  if (afterReject.added !== 0) throw new Error('rejection tried to add a chain');
  if (!afterReject.text.includes('2. Now')) throw new Error('checklist left the network step after a cancelled switch');
  await shot(page, 'first-run-switch-cancelled-1280');

  await page.evaluate(() => {
    window.__veriyieldMock.mode = 'unknown-fail';
    window.__veriyieldMock.calls = [];
  });
  await openChainAndChooseSepolia(page);
  await textIncludes(page, "Your wallet doesn't have Base Sepolia yet (chain id 84532).");
  const failedAdd = await page.evaluate(() => window.__veriyieldMock.chainId);
  if (failedAdd !== '0x1') throw new Error('failed addChain left the original chain');

  await page.evaluate(() => {
    window.__veriyieldMock.mode = 'unknown';
    window.__veriyieldMock.calls = [];
  });
  await openChainAndChooseSepolia(page);
  await textIncludes(page, 'Wallet USDC on Base Sepolia: 0');
  await textIncludes(page, '3. Now');
  const added = await page.evaluate(() => window.__veriyieldMock.added);
  if (!added) throw new Error('4902 did not call wallet_addEthereumChain');
  if (added.chainId !== '0x14a34') throw new Error(`added chain id ${added.chainId}`);
  const rpc = added.rpcUrls?.[0];
  const explorer = added.blockExplorerUrls?.[0];
  if (rpc !== 'https://sepolia.base.org') throw new Error(`rpc ${rpc}`);
  if (explorer !== 'https://sepolia.basescan.org') throw new Error(`explorer ${explorer}`);
  await shot(page, 'first-run-zero-usdc-1280');

  balances.usdc = 2_000_000n;
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await textIncludes(page, '4. Now');
  await textIncludes(page, 'Deposit a small amount');
  await textIncludes(page, 'Wallet USDC on Base Sepolia: 2');
  await shot(page, 'first-run-deposit-1280');

  balances.shares = 1_000_000n;
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await textIncludes(page, 'Vault shares: 1');
  const deposited = await page.evaluate(() => document.body.innerText);
  if (!deposited.includes('4. Done')) throw new Error('deposit step was not done after shares');
  await shot(page, 'first-run-shares-1280');
  const refused = await page.evaluate(() => window.__veriyieldMock.refused);
  if (refused.length) throw new Error(`provider was asked to sign: ${refused.join(',')}`);

  balances.usdc = 0n;
  balances.allowance = 0n;
  balances.shares = 0n;
  const narrow = await browser.newPage();
  narrow.on('pageerror', (error) => console.log('pageerror', error.message));
  await attachRpc(narrow);
  await prepare(narrow, { width: 390 });
  await textIncludes(narrow, '1. Now');
  await shot(narrow, 'first-run-disconnected-390');
  await connectWallet(narrow);
  await textIncludes(narrow, 'Wallet connected');
  await textIncludes(narrow, SHORT);
  await shot(narrow, 'first-run-connected-390');
  await narrow.evaluate(() => { window.__veriyieldMock.mode = 'unknown'; });
  await openChainAndChooseSepolia(narrow);
  await textIncludes(narrow, 'Wallet USDC on Base Sepolia: 0');
  await shot(narrow, 'first-run-zero-usdc-390');
  balances.usdc = 2_000_000n;
  await narrow.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await textIncludes(narrow, '4. Now');
  await shot(narrow, 'first-run-deposit-390');
  balances.shares = 1_000_000n;
  await narrow.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await textIncludes(narrow, '4. Done');
  await shot(narrow, 'first-run-shares-390');

  const hang = await browser.newPage();
  await attachRpc(hang);
  await prepare(hang, { width: 1280 });
  await connectWallet(hang);
  await textIncludes(hang, 'Wallet connected');
  await hang.evaluate(() => { window.__veriyieldMock.mode = 'hang'; });
  await openChainAndChooseSepolia(hang);
  await textIncludes(hang, 'Check your wallet.');
  await shot(hang, 'first-run-switch-pending-1280');
  await textIncludes(hang, 'Approve the network switch in your wallet.', 15000);
  await shot(hang, 'first-run-switch-hint-1280');

  await browser.close();
  console.log('first-run flow passed');
}

main().catch(async (error) => {
  console.error(error);
  const page = globalThis.__page;
  if (page) {
    const dump = await page.evaluate(() => ({
      text: document.body?.innerText?.slice(0, 1500),
      calls: window.__veriyieldMock?.calls?.map((call) => call.method),
      chainId: window.__veriyieldMock?.chainId,
      connected: window.__veriyieldMock?.connected,
    })).catch((dumpError) => dumpError.message);
    console.log(JSON.stringify(dump, null, 2));
  }
  process.exit(1);
});
