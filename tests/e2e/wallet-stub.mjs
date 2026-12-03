/**
 * Injected EIP-1193 wallet for browser smoke tests.
 * Passed to puppeteer evaluateOnNewDocument, so it must stay free of imports.
 * eth_sendTransaction / personal_sign / eth_signTypedData are refused and recorded.
 */
export function installWallet(address) {
  const SIGNING = [
    'eth_sendTransaction',
    'eth_signTransaction',
    'eth_sendRawTransaction',
    'personal_sign',
    'eth_sign',
    'wallet_sendCalls',
    'wallet_sendTransaction',
  ];
  const state = {
    address,
    chainId: '0x1',
    connected: false,
    mode: 'switch',
    connectDelay: 0,
    txMode: 'refuse',
    calls: [],
    refused: [],
    added: null,
  };
  const saved = window.sessionStorage.getItem('veriyield.mock.wallet');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      state.chainId = parsed.chainId || state.chainId;
      state.connected = Boolean(parsed.connected);
      state.mode = parsed.mode || state.mode;
    } catch {
      // A bad snapshot just starts disconnected.
    }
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
  function refuse(method) {
    state.refused.push(method);
    const error = new Error('This smoke test never signs or sends a transaction.');
    error.code = -32601;
    throw error;
  }
  const provider = {
    isMetaMask: true,
    isReady: true,
    _state: { isConnected: true, accounts: state.connected ? [state.address] : [] },
    chainId: state.chainId,
    networkVersion: String(parseInt(state.chainId, 16)),
    selectedAddress: state.connected ? state.address : null,
    request: async ({ method, params }) => {
      state.calls.push({ method, params });
      if (SIGNING.includes(method) || String(method).startsWith('eth_signTypedData')) {
        if (state.txMode === 'reject' && method === 'eth_sendTransaction') {
          state.refused.push(method);
          const error = new Error('User rejected the request.');
          error.code = 4001;
          error.name = 'UserRejectedRequestError';
          throw error;
        }
        refuse(method);
      }
      if (method === 'eth_requestAccounts' || method === 'wallet_requestPermissions') {
        if (state.connectDelay) {
          await new Promise((resolve) => setTimeout(resolve, state.connectDelay));
        }
      }
      if (method === 'eth_requestAccounts') {
        state.connected = true;
        provider.selectedAddress = state.address;
        provider.chainId = state.chainId;
        provider.networkVersion = String(parseInt(state.chainId, 16));
        persist();
        emit('accountsChanged', [state.address]);
        return [state.address];
      }
      if (method === 'eth_accounts') return state.connected ? [state.address] : [];
      if (method === 'eth_chainId') return state.chainId;
      if (method === 'net_version') return String(parseInt(state.chainId, 16));
      if (method === 'eth_blockNumber') return '0x10';
      if (method === 'eth_getBalance') {
        const who = String(params?.[0] || '').toLowerCase();
        if (who && who === String(state.address || '').toLowerCase()) return '0xde0b6b3a7640000';
        return '0x0';
      }
      if (method === 'eth_call') return `0x${'0'.repeat(64)}`;
      if (method === 'wallet_switchEthereumChain') {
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
      if (method === 'wallet_requestPermissions') {
        state.connected = true;
        provider.selectedAddress = state.address;
        persist();
        return [{
          parentCapability: 'eth_accounts',
          caveats: [{ type: 'restrictReturnedAccounts', value: [state.address] }],
        }];
      }
      if (method === 'wallet_getPermissions') {
        return state.connected ? [{ parentCapability: 'eth_accounts' }] : [];
      }
      if (method === 'metamask_getProviderState') {
        return {
          isUnlocked: true,
          accounts: state.connected ? [state.address] : [],
          chainId: state.chainId,
          networkVersion: String(parseInt(state.chainId, 16)),
        };
      }
      if (method === 'wallet_revokePermissions') return null;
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
