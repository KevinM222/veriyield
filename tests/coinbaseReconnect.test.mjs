import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createConfig, http, connect, disconnect, reconnect, switchChain, getAccount } from '@wagmi/core';
import { createStorage, noopStorage } from '@wagmi/core';
import { numberToHex } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import {
  attachRestoredProviderListeners,
  configureCoinbaseConnect,
  silentCoinbaseConnect,
} from '../app/coinbaseReconnect.js';

const ADDRESS = '0x1111111111111111111111111111111111111111';

function createProvider(initialChainId = base.id) {
  let chainId = initialChainId;
  const listeners = {
    accountsChanged: new Set(),
    chainChanged: new Set(),
    disconnect: new Set(),
  };
  return {
    listenerCount(event) {
      return listeners[event]?.size ?? 0;
    },
    on(event, handler) {
      listeners[event].add(handler);
    },
    removeListener(event, handler) {
      listeners[event]?.delete(handler);
    },
    disconnect() {},
    async request({ method, params }) {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [ADDRESS];
      if (method === 'eth_chainId') return numberToHex(chainId);
      if (method === 'wallet_switchEthereumChain') {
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

function fakeSdkConnector(provider, id) {
  let accountsChanged = null;
  let chainChanged = null;
  let disconnectHandler = null;
  return (config) => ({
    id,
    name: id,
    type: id,
    async connect() {
      const provider = await this.getProvider();
      if (!accountsChanged) {
        accountsChanged = this.onAccountsChanged.bind(this);
        provider.on('accountsChanged', accountsChanged);
      }
      if (!chainChanged) {
        chainChanged = this.onChainChanged.bind(this);
        provider.on('chainChanged', chainChanged);
      }
      if (!disconnectHandler) {
        disconnectHandler = this.onDisconnect.bind(this);
        provider.on('disconnect', disconnectHandler);
      }
      return {
        accounts: await this.getAccounts(),
        chainId: await this.getChainId(),
      };
    },
    async disconnect() {
      const current = await this.getProvider();
      if (accountsChanged) {
        current.removeListener('accountsChanged', accountsChanged);
        accountsChanged = null;
      }
      if (chainChanged) {
        current.removeListener('chainChanged', chainChanged);
        chainChanged = null;
      }
      if (disconnectHandler) {
        current.removeListener('disconnect', disconnectHandler);
        disconnectHandler = null;
      }
      current.disconnect();
    },
    async getAccounts() {
      const current = await this.getProvider();
      return current.request({ method: 'eth_accounts' });
    },
    async getChainId() {
      const current = await this.getProvider();
      return Number(await current.request({ method: 'eth_chainId' }));
    },
    async getProvider() {
      return provider;
    },
    async isAuthorized() {
      return (await this.getAccounts()).length > 0;
    },
    async switchChain({ chainId }) {
      const current = await this.getProvider();
      await current.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: numberToHex(chainId) }],
      });
      return config.chains.find((chain) => chain.id === chainId);
    },
    onAccountsChanged() {},
    onChainChanged(chain) {
      config.emitter.emit('change', { chainId: Number(chain) });
    },
    async onDisconnect() {
      config.emitter.emit('disconnect');
    },
  });
}

function configFor(provider, id) {
  return createConfig({
    chains: [base, baseSepolia],
    connectors: [fakeSdkConnector(provider, id)],
    multiInjectedProviderDiscovery: false,
    ssr: true,
    storage: createStorage({ storage: noopStorage }),
    transports: {
      [base.id]: http('http://127.0.0.1:9'),
      [baseSepolia.id]: http('http://127.0.0.1:9'),
    },
  });
}

test('a fresh connect and a restored Base or Coinbase session both hear chain changes', async () => {
  for (const id of ['baseAccount', 'coinbaseWalletSDK']) {
    const provider = createProvider(base.id);
    const config = configFor(provider, id);
    configureCoinbaseConnect(config);
    const connector = config.connectors[0];

    await connect(config, { connector });
    assert.equal(provider.listenerCount('chainChanged'), 1, `${id} fresh connect`);
    assert.equal(getAccount(config).chainId, base.id);

    await disconnect(config, { connector });
    assert.equal(provider.listenerCount('chainChanged'), 0, `${id} disconnect`);

    const restored = await reconnect(config);
    assert.equal(restored.length, 1);
    assert.equal(provider.listenerCount('chainChanged'), 1, `${id} restored session`);
    await attachRestoredProviderListeners(connector);
    assert.equal(provider.listenerCount('chainChanged'), 1, `${id} listeners stay single`);

    await switchChain(config, { chainId: baseSepolia.id });
    assert.equal(getAccount(config).chainId, baseSepolia.id, `${id} switchChain updates wagmi`);
    assert.equal(config.state.chainId, baseSepolia.id);
  }
});

test('the first Coinbase connect still drops the chain id and a restore does not', async () => {
  const calls = [];
  const connect = async (parameters) => {
    calls.push(parameters);
    return { accounts: [ADDRESS], chainId: 1 };
  };
  const connector = {
    async getAccounts() {
      return [];
    },
    async getChainId() {
      return 1;
    },
    async getProvider() {
      return { on() {}, removeListener() {} };
    },
    onAccountsChanged() {},
    onChainChanged() {},
    onDisconnect() {},
  };
  await silentCoinbaseConnect(connector, connect, { chainId: base.id });
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0], 'chainId'), false);

  connector.getAccounts = async () => [ADDRESS];
  await silentCoinbaseConnect(connector, connect, { chainId: base.id, isReconnecting: false });
  assert.equal(calls[1].chainId, base.id);

  const restored = await silentCoinbaseConnect(connector, connect, { isReconnecting: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(restored.accounts, [ADDRESS]);
  assert.equal(restored.chainId, 1);
});

test('a provider failure clears the listener cache so a later reconnect can attach', async () => {
  const provider = createProvider(base.id);
  let calls = 0;
  const connector = {
    async getProvider() {
      calls += 1;
      if (calls === 1) throw new Error('provider down');
      return provider;
    },
    onAccountsChanged() {},
    onChainChanged() {},
    onDisconnect() {},
  };
  await assert.rejects(() => attachRestoredProviderListeners(connector), /provider down/);
  assert.equal(connector.__vyListeners, undefined);
  await attachRestoredProviderListeners(connector);
  assert.equal(provider.listenerCount('chainChanged'), 1);
  assert.equal(provider.listenerCount('accountsChanged'), 1);
  assert.equal(provider.listenerCount('disconnect'), 1);
});

test('providers.js keeps the chain order and a transport for every chain, including Base Sepolia', () => {
  const source = readFileSync(new URL('../app/providers.js', import.meta.url), 'utf8');
  const reconnect = readFileSync(new URL('../app/coinbaseReconnect.js', import.meta.url), 'utf8');
  const notice = readFileSync(new URL('../app/dashboard/_lib/switchNotice.js', import.meta.url), 'utf8');
  assert.match(source, /const chains = \[base, mainnet, arbitrum, optimism, polygon, avalanche, robinhoodChain, baseSepolia\]/);
  assert.match(source, /transports: Object\.fromEntries\(chains\.map/);
  assert.match(source, /http\(\)/);
  assert.match(source, /configureCoinbaseConnect/);
  assert.match(source, /MutationCache/);
  assert.match(notice, /mutationKey/);
  assert.match(notice, /switchChain/);
  assert.match(reconnect, /parameters\?\.isReconnecting/);
  assert.match(reconnect, /delete rest\.chainId/);
  assert.match(reconnect, /attachRestoredProviderListeners/);
  assert.match(source, /noteExternalChainChange/);
  assert.equal(baseSepolia.id, 84532);
  assert.equal(baseSepolia.rpcUrls.default.http[0], 'https://sepolia.base.org');
  assert.equal(baseSepolia.blockExplorers.default.url, 'https://sepolia.basescan.org');
});
