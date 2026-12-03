import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createConfig, http, connect, switchChain, getAccount } from '@wagmi/core';
import { createStorage, noopStorage } from '@wagmi/core';
import { numberToHex } from 'viem';
import {
  arbitrum,
  avalanche,
  base,
  baseSepolia,
  mainnet,
  optimism,
  polygon,
  robinhood,
} from 'wagmi/chains';

const ADDRESS = '0x1111111111111111111111111111111111111111';
const SELECTOR_CHAINS = [base, mainnet, arbitrum, optimism, polygon, avalanche, robinhood, baseSepolia];

function createProvider(initialChainId) {
  let chainId = initialChainId;
  const listeners = { chainChanged: new Set() };
  return {
    on(event, handler) {
      listeners[event]?.add(handler);
    },
    removeListener(event, handler) {
      listeners[event]?.delete(handler);
    },
    async request({ method, params }) {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [ADDRESS];
      if (method === 'eth_chainId') return numberToHex(chainId);
      if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') {
        chainId = Number(params[0].chainId);
        for (const handler of listeners.chainChanged) handler(numberToHex(chainId));
        return null;
      }
      const error = new Error(`unexpected ${method}`);
      error.code = 4200;
      throw error;
    },
  };
}

function connector(provider) {
  return (config) => ({
    id: 'mock',
    name: 'Mock',
    type: 'mock',
    async connect() {
      const current = await this.getProvider();
      current.on('chainChanged', this.onChainChanged.bind(this));
      return { accounts: await this.getAccounts(), chainId: await this.getChainId() };
    },
    async disconnect() {},
    async getAccounts() {
      return (await this.getProvider()).request({ method: 'eth_accounts' });
    },
    async getChainId() {
      return Number(await (await this.getProvider()).request({ method: 'eth_chainId' }));
    },
    async getProvider() {
      return provider;
    },
    async isAuthorized() {
      return true;
    },
    async switchChain({ chainId }) {
      const current = await this.getProvider();
      try {
        await current.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: numberToHex(chainId) }],
        });
      } catch (error) {
        if (error.code !== 4902) throw error;
        const chain = config.chains.find((item) => item.id === chainId);
        await current.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: numberToHex(chainId),
            chainName: chain.name,
            rpcUrls: chain.rpcUrls.default.http,
          }],
        });
      }
      return config.chains.find((item) => item.id === chainId);
    },
    onAccountsChanged() {},
    onChainChanged(chain) {
      config.emitter.emit('change', { chainId: Number(chain) });
    },
    async onDisconnect() {},
  });
}

test('the RainbowKit chain list switches every selector chain, including Base Sepolia', async () => {
  const source = readFileSync(new URL('../app/providers.js', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../app/dashboard/page.js', import.meta.url), 'utf8');
  assert.match(source, /const chains = \[base, mainnet, arbitrum, optimism, polygon, avalanche, robinhoodChain, baseSepolia\]/);
  assert.equal((page.match(/<ConnectButton \/>/g) || []).length, 1);
  assert.equal(page.includes('EVM Chains'), false);
  assert.equal(page.includes('Switch to Base Sepolia'), false);

  const provider = createProvider(base.id);
  const config = createConfig({
    chains: SELECTOR_CHAINS,
    connectors: [connector(provider)],
    multiInjectedProviderDiscovery: false,
    ssr: true,
    storage: createStorage({ storage: noopStorage }),
    transports: Object.fromEntries(SELECTOR_CHAINS.map((chain) => [chain.id, http('http://127.0.0.1:9')])),
  });
  await connect(config, { connector: config.connectors[0] });
  assert.equal(SELECTOR_CHAINS.length, 8);
  for (const chain of SELECTOR_CHAINS) {
    await switchChain(config, { chainId: chain.id });
    assert.equal(getAccount(config).chainId, chain.id, chain.name);
  }
  assert.equal(getAccount(config).chainId, baseSepolia.id);
});
