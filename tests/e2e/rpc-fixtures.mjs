/**
 * Canned JSON-RPC answers for the public clients. Reads never touch a live chain.
 * Signing methods are refused here as well as in the injected wallet.
 */
import { readFileSync } from 'node:fs';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  multicall3Abi,
} from 'viem';

const manifest = JSON.parse(readFileSync(new URL('../../contracts/deployments/base-sepolia.json', import.meta.url), 'utf8'));

const SEQUENCERS = new Set([
  '0xbcf85224fc0756b9fa45aa7892530b47e10b6433',
  '0xfdb631f5ee196f0ed6faa767959853a9f217697d',
  '0x371ead81c9102c9bf4874a9075ffff170f2ee389',
]);

const DATA_PROVIDERS = new Set([
  '0x0a16f2fcc0d44fae41cc54e079281d84a363becd',
  '0x0f43731eb8d45a581f4a36dd74f5f358bc90c73a',
  '0x243aa95cac2a25651eda86e80bee66114413c43b',
]);

const SHARE_UNIT = 1_000_000n;

const readAbi = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'maxDeposit', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'maxWithdraw', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'maxRedeem', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'convertToAssets', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'pricePerShare', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'totalAssets', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'minimum_total_idle', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'minIdleBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'epochMoveBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'cooldown', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'configs',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [
      { name: 'approved', type: 'bool' },
      { name: 'capAbs', type: 'uint256' },
      { name: 'capBps', type: 'uint256' },
    ],
  },
  { type: 'function', name: 'totalIdle', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'totalDebt', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'strategies',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [
      { name: 'activation', type: 'uint256' },
      { name: 'last_report', type: 'uint256' },
      { name: 'current_debt', type: 'uint256' },
      { name: 'max_debt', type: 'uint256' },
    ],
  },
  { type: 'function', name: 'lastReport', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'allocators', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'lastMove', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'vault', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'cap', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'pausedUntil', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'launchUnpaused', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'VAULT', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'asset', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'available_deposit_limit', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'latestRoundData',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { type: 'uint80' },
      { type: 'int256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint80' },
    ],
  },
  {
    type: 'function',
    name: 'getReserveData',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [
      { type: 'uint256' },
      { type: 'uint128' },
      { type: 'uint128' },
      { type: 'uint128' },
      { type: 'uint128' },
      { type: 'uint128' },
      { type: 'uint40' },
      { type: 'uint16' },
      { type: 'address' },
      { type: 'address' },
      { type: 'address' },
      { type: 'address' },
      { type: 'uint128' },
      { type: 'uint128' },
      { type: 'uint128' },
    ],
  },
];

const dataProviderAbi = [
  {
    type: 'function',
    name: 'getReserveData',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint40' },
    ],
  },
];

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000001';

function hexQuantity(value) {
  return `0x${value.toString(16)}`;
}

export function createScenario() {
  return {
    account: '',
    usdc: manifest.usdc.toLowerCase(),
    vault: manifest.vault.toLowerCase(),
    hook: manifest.hook.toLowerCase(),
    pool: manifest.aavePool.toLowerCase(),
    usdcFeed: manifest.usdcUsdFeed.toLowerCase(),
    vaultAddress: manifest.vault,
    usdcAddress: manifest.usdc,
    nativeWei: 1_000_000_000_000_000_000n,
    usdcBalance: 0n,
    allowance: 0n,
    shares: 0n,
    shareValue: 0n,
    maxDeposit: 1_000_000_000_000n,
    maxWithdraw: 0n,
    maxRedeem: 0n,
    pricePerShare: SHARE_UNIT,
    totalAssets: 0n,
    cap: 1_000_000_000_000_000n,
    feedAgeSeconds: 0,
    pausedUntil: 0n,
    tokenBalances: new Map(),
    failCalls: false,
    holdReads: false,
    forbidden: [],
    unknown: [],
    chainHead: null,
    minIdleBps: 2_000n,
    epochMoveBps: 2_500n,
    cooldown: 3_600n,
    minimumIdle: 0n,
    keeperAddress: '',
    strategyLastMove: 0n,
  };
}

function nowSeconds() {
  return BigInt(Math.floor(Date.now() / 1000));
}

/**
 * One clock for a scripted chain head. A later read must not make the
 * 30-day sample look like 29 days just because the request took a second.
 */
function scenarioNow(scenario) {
  if (!scenario.chainHead) return nowSeconds();
  if (typeof scenario.clockSeconds !== "bigint") scenario.clockSeconds = nowSeconds();
  return scenario.clockSeconds;
}

function encode(abi, functionName, result) {
  return encodeFunctionResult({ abi, functionName, result });
}

function answerDecoded(decoded, target, scenario) {
  const to = String(target || '').toLowerCase();
  const name = decoded.functionName;
  if (name === 'balanceOf') {
    if (to === scenario.vault) return encode(readAbi, name, scenario.shares);
    if (to === scenario.usdc) return encode(readAbi, name, scenario.usdcBalance);
    return encode(readAbi, name, scenario.tokenBalances.get(to) ?? 0n);
  }
  if (name === 'allowance') {
    return encode(readAbi, name, to === scenario.usdc ? scenario.allowance : 0n);
  }
  if (name === 'decimals') return encode(readAbi, name, 8);
  if (name === 'symbol') return encode(readAbi, name, 'TKN');
  if (name === 'maxDeposit') return encode(readAbi, name, scenario.maxDeposit);
  if (name === 'maxWithdraw') return encode(readAbi, name, scenario.maxWithdraw);
  if (name === 'maxRedeem') return encode(readAbi, name, scenario.maxRedeem);
  if (name === 'convertToAssets') {
    const shares = decoded.args[0];
    const assets = shares === SHARE_UNIT ? scenario.pricePerShare : scenario.shareValue;
    return encode(readAbi, name, assets);
  }
  if (name === 'pricePerShare') return encode(readAbi, name, scenario.pricePerShare);
  if (name === 'totalAssets') return encode(readAbi, name, scenario.totalAssets);
  if (name === 'minimum_total_idle') return encode(readAbi, name, scenario.minimumIdle ?? 0n);
  if (name === 'minIdleBps') return encode(readAbi, name, scenario.minIdleBps ?? 2_000n);
  if (name === 'epochMoveBps') return encode(readAbi, name, scenario.epochMoveBps ?? 2_500n);
  if (name === 'cooldown') return encode(readAbi, name, scenario.cooldown ?? 3_600n);
  if (name === 'configs') {
    return encode(readAbi, name, [scenario.strategyApproved ?? true, scenario.strategyCapAbs ?? 40_000_000_000n, scenario.strategyCapBps ?? 8_000n]);
  }
  if (name === 'totalIdle') return encode(readAbi, name, scenario.totalIdle ?? 0n);
  if (name === 'totalDebt') return encode(readAbi, name, scenario.totalDebt ?? 0n);
  if (name === 'strategies') {
    return encode(readAbi, name, [
      scenario.strategyActivation ?? 0n,
      scenario.strategyLastReport ?? 0n,
      scenario.strategyDebt ?? 0n,
      scenario.strategyMaxDebt ?? 0n,
    ]);
  }
  if (name === 'lastReport') return encode(readAbi, name, scenario.reporterLastReport ?? 0n);
  if (name === 'allocators') {
    const who = String(decoded.args?.[0] || '').toLowerCase();
    if (scenario.keeperAddress && who === scenario.keeperAddress.toLowerCase()) {
      return encode(readAbi, name, true);
    }
    return encode(readAbi, name, Boolean(scenario.allocatorRegistered));
  }
  if (name === 'lastMove') {
    const who = String(decoded.args?.[0] || '').toLowerCase();
    if (who === manifest.strategy.toLowerCase()) {
      return encode(readAbi, name, scenario.strategyLastMove ?? 0n);
    }
    return encode(readAbi, name, 0n);
  }
  if (name === 'vault') return encode(readAbi, name, scenario.vaultAddress);
  if (name === 'cap') return encode(readAbi, name, scenario.cap);
  if (name === 'pausedUntil') return encode(readAbi, name, scenario.pausedUntil);
  if (name === 'launchUnpaused') return encode(readAbi, name, scenario.launchUnpaused ?? true);
  if (name === 'VAULT') return encode(readAbi, name, scenario.vaultAddress);
  if (name === 'asset') return encode(readAbi, name, scenario.usdcAddress);
  if (name === 'available_deposit_limit') return encode(readAbi, name, scenario.maxDeposit);
  if (name === 'latestRoundData') {
    const now = nowSeconds();
    if (SEQUENCERS.has(to)) {
      return encode(readAbi, name, [1n, 0n, now - 7_200n, now - 7_200n, 1n]);
    }
    const answer = to === scenario.usdcFeed ? (scenario.usdcAnswer ?? 100_000_000n) : 300_000_000_000n;
    const age = BigInt(scenario.feedAgeSeconds || 0);
    const updated = age > 0n && now > age ? now - age : now;
    return encode(readAbi, name, [1n, answer, updated, updated, 1n]);
  }
  if (name === 'getReserveData') {
    const now = nowSeconds();
    if (DATA_PROVIDERS.has(to)) {
      return encode(dataProviderAbi, name, [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 10n ** 27n, 10n ** 27n, now]);
    }
    return encode(readAbi, name, [
      0n,
      10n ** 27n,
      0n,
      10n ** 27n,
      0n,
      0n,
      now,
      0,
      ZERO_ADDRESS,
      ZERO_ADDRESS,
      ZERO_ADDRESS,
      ZERO_ADDRESS,
      0n,
      0n,
      0n,
    ]);
  }
  return null;
}

function nativeBalance(address, scenario) {
  const who = String(address || '').toLowerCase();
  const account = String(scenario.account || '').toLowerCase();
  return who && who === account ? scenario.nativeWei : 0n;
}

function answerDirect(target, data, scenario) {
  const calldata = data || '0x';
  try {
    const balanceRead = decodeFunctionData({ abi: multicall3Abi, data: calldata });
    if (balanceRead.functionName === 'getEthBalance') {
      return encodeFunctionResult({
        abi: multicall3Abi,
        functionName: 'getEthBalance',
        result: nativeBalance(balanceRead.args[0], scenario),
      });
    }
  } catch {
    // Not a multicall balance read.
  }
  try {
    const decoded = decodeFunctionData({ abi: readAbi, data: calldata });
    const encoded = answerDecoded(decoded, target, scenario);
    if (encoded) return encoded;
  } catch {
    // Unknown selector. A zero word keeps the multicall itself successful.
  }
  const selector = String(calldata).slice(0, 10).toLowerCase();
  if (selector && selector !== '0x' && !scenario.unknown.includes(selector)) scenario.unknown.push(selector);
  return `0x${'0'.repeat(64)}`;
}

export function answerEthCall(params, scenario) {
  const tx = params?.[0] || {};
  const data = tx.data || '0x';
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: multicall3Abi, data });
  } catch {
    decoded = null;
  }
  if (decoded && (decoded.functionName === 'aggregate3' || decoded.functionName === 'aggregate3Value')) {
    const results = decoded.args[0].map((call) => {
      if (scenario.failCalls) return { success: false, returnData: '0x' };
      return { success: true, returnData: answerDirect(call.target, call.callData, scenario) };
    });
    return encodeFunctionResult({
      abi: multicall3Abi,
      functionName: 'aggregate3',
      result: results,
    });
  }
  if (scenario.failCalls) {
    const error = new Error('execution reverted');
    error.reverted = true;
    throw error;
  }
  return answerDirect(tx.to, data, scenario);
}

function chainIdForUrl(url) {
  const value = String(url || '').toLowerCase();
  if (value.includes('sepolia.base.org') || value.includes('base-sepolia')) return 84532;
  if (value.includes('base.org')) return 8453;
  if (value.includes('arbitrum')) return 42161;
  if (value.includes('optimism')) return 10;
  if (value.includes('polygon') || value.includes('matic')) return 137;
  if (value.includes('avax')) return 43114;
  if (value.includes('robinhood')) return 4663;
  return 1;
}

function isSigning(method) {
  return method === 'eth_sendTransaction'
    || method === 'eth_signTransaction'
    || method === 'eth_sendRawTransaction'
    || method === 'personal_sign'
    || method === 'eth_sign'
    || String(method).startsWith('eth_signTypedData');
}

function keeperGrantLogs(scenario) {
  if (!scenario.keeperAddress) return [];
  const topics = encodeEventTopics({
    abi: [{
      type: 'event',
      name: 'AllocatorSet',
      inputs: [
        { name: 'who', type: 'address', indexed: true },
        { name: 'ok', type: 'bool', indexed: false },
      ],
    }],
    eventName: 'AllocatorSet',
    args: { who: scenario.keeperAddress },
  });
  const data = encodeAbiParameters([{ type: 'bool' }], [true]);
  return [{
    address: manifest.allocatorGuard,
    topics,
    data,
    blockNumber: '0x10',
    blockHash: `0x${'11'.repeat(32)}`,
    transactionHash: `0x${'ab'.repeat(32)}`,
    logIndex: '0x0',
    removed: false,
  }];
}

function headBlock(scenario) {
  return typeof scenario.chainHead === 'bigint' ? scenario.chainHead : 0x10n;
}

function blockResult(param, scenario) {
  const head = headBlock(scenario);
  let number = head;
  if (typeof param === 'string' && param.startsWith('0x')) {
    try {
      number = BigInt(param);
    } catch {
      number = head;
    }
  }
  const ageBlocks = head > number ? head - number : 0n;
  const timestamp = scenario.chainHead ? scenarioNow(scenario) - ageBlocks / 5n : nowSeconds();
  const now = hexQuantity(timestamp);
  return {
    number: hexQuantity(number),
    timestamp: now,
    hash: `0x${'11'.repeat(32)}`,
    parentHash: `0x${'22'.repeat(32)}`,
    baseFeePerGas: '0x1',
    gasLimit: '0x1c9c380',
    miner: ZERO_ADDRESS,
    transactions: [],
  };
}

export function rpcResult(request, scenario, url) {
  const { id, method, params } = request;
  if (isSigning(method)) {
    scenario.forbidden.push(method);
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'This smoke test never signs or sends a transaction.' },
    };
  }
  if (method === 'eth_chainId') {
    return { jsonrpc: '2.0', id, result: hexQuantity(BigInt(chainIdForUrl(url))) };
  }
  if (method === 'eth_blockNumber') return { jsonrpc: '2.0', id, result: hexQuantity(headBlock(scenario)) };
  if (method === 'eth_getBalance') {
    const value = nativeBalance(params?.[0]?.address || params?.[0], scenario);
    return { jsonrpc: '2.0', id, result: hexQuantity(value) };
  }
  if (method === 'eth_gasPrice' || method === 'eth_maxPriorityFeePerGas') {
    return { jsonrpc: '2.0', id, result: '0x3b9aca00' };
  }
  if (method === 'eth_estimateGas') return { jsonrpc: '2.0', id, result: '0x5208' };
  if (method === 'eth_getTransactionCount') return { jsonrpc: '2.0', id, result: '0x1' };
  if (method === 'eth_getCode') return { jsonrpc: '2.0', id, result: '0x01' };
  if (method === 'eth_getLogs') return { jsonrpc: '2.0', id, result: keeperGrantLogs(scenario) };
  if (method === 'eth_getBlockByNumber' || method === 'eth_getBlockByHash') {
    return { jsonrpc: '2.0', id, result: blockResult(params?.[0], scenario) };
  }
  if (method === 'eth_call') {
    try {
      return { jsonrpc: '2.0', id, result: answerEthCall(params, scenario) };
    } catch (error) {
      return { jsonrpc: '2.0', id, error: { code: 3, message: error.message || 'execution reverted', data: '0x' } };
    }
  }
  return { jsonrpc: '2.0', id, result: '0x0' };
}

export function isJsonRpc(body) {
  if (Array.isArray(body)) return body.length > 0 && body.every((item) => item && item.jsonrpc === '2.0' && item.method);
  return Boolean(body && body.jsonrpc === '2.0' && body.method);
}

export function shouldHold(body, scenario) {
  if (!scenario.holdReads) return false;
  const items = Array.isArray(body) ? body : [body];
  return items.some((item) => item.method === 'eth_call' || item.method === 'eth_getBalance');
}

export function rpcResponse(body, scenario, url) {
  if (Array.isArray(body)) return body.map((item) => rpcResult(item, scenario, url));
  return rpcResult(body, scenario, url);
}
