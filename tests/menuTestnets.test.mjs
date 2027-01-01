import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { MENU_OPT_OUT_CHAIN_IDS, MENU_TESTNET_ORDER, selectMenuTestnets } from '../app/menuTestnets.js';

const VAULT = '0x1111111111111111111111111111111111111111';
const realIndex = JSON.parse(readFileSync(new URL('../contracts/deployments/index.json', import.meta.url), 'utf8'));

function row(chainId, extra = {}) {
  return { chainId, name: 'x', type: 'evm', status: 'planned', vault: '', rpcUrls: [], ...extra };
}

function fixture(extraRows) {
  const copy = structuredClone(realIndex);
  for (const extra of extraRows) {
    const at = copy.chains.findIndex((item) => item.chainId === extra.chainId);
    if (at >= 0) copy.chains[at] = { ...copy.chains[at], ...extra };
    else copy.chains.push(extra);
  }
  return copy;
}

const ids = (index, options) => selectMenuTestnets(index, options).map((item) => item.chainId);

test('the current index.json adds no testnet, so the menu stays at today\'s 8 entries', () => {
  assert.deepEqual(selectMenuTestnets(realIndex), []);
  assert.deepEqual([...MENU_OPT_OUT_CHAIN_IDS], []);
  const source = readFileSync(new URL('../app/providers.js', import.meta.url), 'utf8');
  assert.match(source, /const chains = \[base, mainnet, arbitrum, optimism, polygon, avalanche, robinhoodChain, baseSepolia\]/);
  assert.match(source, /chains\.push\(\.\.\.menuTestnets\.map/);
});

test('one extra live testnet is selected and carries its https rpcUrls', () => {
  const index = fixture([{ chainId: 421614, status: 'deployed', vault: VAULT, rpcUrls: ['https://sepolia-rollup.arbitrum.io/rpc', 'http://insecure.example', 'https://arbitrum-sepolia.publicnode.com'] }]);
  assert.deepEqual(selectMenuTestnets(index), [{
    chainId: 421614,
    rpcUrls: ['https://sepolia-rollup.arbitrum.io/rpc', 'https://arbitrum-sepolia.publicnode.com'],
  }]);
});

test('status "live" and a vault inside addresses also qualify', () => {
  const index = fixture([{ chainId: 11155111, status: 'live', addresses: { vault: VAULT } }]);
  assert.deepEqual(ids(index), [11155111]);
});

test('several live testnets follow the fixed order regardless of index order', () => {
  const index = fixture([
    { chainId: 80002, status: 'deployed', vault: VAULT },
    { chainId: 43113, status: 'deployed', vault: VAULT },
    { chainId: 11155420, status: 'deployed', vault: VAULT },
    { chainId: 11155111, status: 'deployed', vault: VAULT },
    { chainId: 421614, status: 'deployed', vault: VAULT },
  ]);
  index.chains.reverse();
  assert.deepEqual(ids(index), [...MENU_TESTNET_ORDER]);
  assert.deepEqual([...MENU_TESTNET_ORDER], [11155111, 421614, 11155420, 43113, 80002]);
});

test('retired, planned, partial without a vault, and non-EVM rows do not show', () => {
  assert.deepEqual(ids(fixture([{ chainId: 421614, status: 'retired', vault: VAULT }])), []);
  assert.deepEqual(ids(fixture([{ chainId: 421614, status: 'deployed', vault: VAULT, retired: true }])), []);
  assert.deepEqual(ids(fixture([{ chainId: 11155111, status: 'planned', vault: VAULT }])), []);
  assert.deepEqual(ids(fixture([{ chainId: 11155111, status: 'partial', vault: VAULT }])), []);
  assert.deepEqual(ids(fixture([{ chainId: 43113, status: 'deployed', vault: '', coverage: { mode: 'partial' } }])), []);
  assert.deepEqual(ids(fixture([{ chainId: 43113, status: 'deployed', vault: '0x0000000000000000000000000000000000000000' }])), []);
  assert.deepEqual(ids(fixture([{ chainId: 11155420, status: 'deployed', vault: VAULT, type: 'svm' }])), []);
});

test('a retired row does not hide a separate live row for the same chain', () => {
  const index = fixture([{ chainId: 421614, status: 'deployed', vault: VAULT }]);
  index.chains.push(row(421614, { status: 'retired', vault: VAULT, version: 'v2' }));
  assert.deepEqual(ids(index), [421614]);
});

test('opt-out: row "menu": false or the app override list hides a live testnet', () => {
  const index = fixture([{ chainId: 421614, status: 'deployed', vault: VAULT }, { chainId: 11155420, status: 'deployed', vault: VAULT }]);
  assert.deepEqual(ids(index), [421614, 11155420]);
  assert.deepEqual(ids(index, { optOutChainIds: [421614] }), [11155420]);
  const flagged = fixture([{ chainId: 421614, status: 'deployed', vault: VAULT, menu: false }, { chainId: 11155420, status: 'deployed', vault: VAULT }]);
  assert.deepEqual(ids(flagged), [11155420]);
});

test('Base Sepolia, mainnets and unknown chains are never added by the index', () => {
  const index = fixture([
    { chainId: 8453, status: 'deployed', vault: VAULT },
    { chainId: 1, status: 'deployed', vault: VAULT },
    { chainId: 137, status: 'deployed', vault: VAULT },
  ]);
  index.chains.push(row(999999, { status: 'deployed', vault: VAULT }));
  assert.deepEqual(ids(index), []);
  assert.equal(MENU_TESTNET_ORDER.includes(84532), false);
});

test('a malformed index selects nothing', () => {
  for (const bad of [null, undefined, {}, { chains: 'nope' }, 42]) assert.deepEqual(selectMenuTestnets(bad), []);
});

function selectedRpcUrls(rpcUrls) {
  return selectMenuTestnets(fixture([{ chainId: 421614, status: 'deployed', vault: VAULT, rpcUrls }]))[0].rpcUrls;
}

test('drops an RPC URL with user:pass@ credentials', () => {
  assert.deepEqual(selectedRpcUrls([
    'https://user:pass@rpc.example/',
    'https://user@rpc.example/',
    'https://:pass@rpc.example/',
  ]), []);
});

test('drops an RPC URL with a ?apikey= query string', () => {
  assert.deepEqual(selectedRpcUrls(['https://rpc.example/?apikey=X']), []);
});

test('drops an RPC URL with a fragment', () => {
  assert.deepEqual(selectedRpcUrls(['https://rpc.example/#apikey=X']), []);
});

test('keeps a plain https RPC URL when other URLs are dropped', () => {
  assert.deepEqual(selectedRpcUrls([
    'https://user:pass@rpc.example/',
    'https://rpc.example/ext/bc/C/rpc',
    'https://other.example/?apikey=X',
    'https://third.example/#fragment',
  ]), ['https://rpc.example/ext/bc/C/rpc']);
});

test('the build loader emits only filtered menu testnets from the index', async () => {
  const { createRequire } = await import('node:module');
  const loader = createRequire(import.meta.url)('../config/menuTestnetsLoader.js');
  const dependencies = [];
  const output = await new Promise((resolve, reject) => {
    loader.call({
      addDependency(file) { dependencies.push(file); },
      async() { return (error, result) => (error ? reject(error) : resolve(result)); },
    });
  });
  assert.equal(output, `export default ${JSON.stringify(selectMenuTestnets(realIndex))};`);
  assert.equal(dependencies.length, 2);
  const source = readFileSync(new URL('../app/providers.js', import.meta.url), 'utf8');
  assert.equal(source.includes('../contracts/deployments/index.json'), false);
  assert.match(source, /from '.\/menuTestnetsData'/);
});
