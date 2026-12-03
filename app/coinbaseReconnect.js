const LISTENER_EVENTS = [
  ['accountsChanged', 'onAccountsChanged'],
  ['chainChanged', 'onChainChanged'],
  ['disconnect', 'onDisconnect'],
];

export function opensCoinbasePrompt(connector) {
  const rkId = connector.rkDetails?.id;
  return (
    connector.id === 'baseAccount'
    || connector.id === 'coinbaseWalletSDK'
    || rkId === 'base'
    || rkId === 'coinbase'
  );
}

// baseAccount and coinbaseWalletSDK attach provider listeners only inside
// connect(). A restored session must attach those same handlers or wagmi
// never hears chainChanged.
export function attachRestoredProviderListeners(connector) {
  if (connector.__vyListeners) return connector.__vyListeners.ready;
  const state = { attached: false, provider: null, handlers: {}, ready: null };
  state.ready = (async () => {
    try {
      const provider = await connector.getProvider();
      if (!provider || typeof provider.on !== 'function') return;
      state.provider = provider;
      for (const [event, method] of LISTENER_EVENTS) {
        if (typeof connector[method] !== 'function') continue;
        const handler = connector[method].bind(connector);
        state.handlers[event] = handler;
        provider.on(event, handler);
      }
      state.attached = true;
    } catch (error) {
      // A thrown getProvider() must not stick, or the next reconnect
      // returns this rejected attempt and never attaches.
      if (connector.__vyListeners === state) connector.__vyListeners = undefined;
      throw error;
    }
  })();
  connector.__vyListeners = state;
  return state.ready;
}

export async function removeRestoredProviderListeners(connector) {
  const state = connector.__vyListeners;
  if (!state) return;
  await state.ready;
  const provider = state.provider;
  if (provider && typeof provider.removeListener === 'function') {
    for (const [event, handler] of Object.entries(state.handlers)) {
      provider.removeListener(event, handler);
    }
  }
  connector.__vyListeners = undefined;
}

function wrapConnectorDisconnect(connector) {
  if (connector.disconnect?.__vyWrapped) return;
  const disconnect = typeof connector.disconnect === 'function'
    ? connector.disconnect.bind(connector)
    : null;
  const wrappedDisconnect = async (...args) => {
    await removeRestoredProviderListeners(connector);
    if (disconnect) return disconnect(...args);
    return undefined;
  };
  wrappedDisconnect.__vyWrapped = true;
  connector.disconnect = wrappedDisconnect;

  if (typeof connector.onDisconnect === 'function' && !connector.onDisconnect.__vyWrapped) {
    const onDisconnect = connector.onDisconnect.bind(connector);
    const wrapped = async (...args) => {
      await removeRestoredProviderListeners(connector);
      return onDisconnect(...args);
    };
    wrapped.__vyWrapped = true;
    connector.onDisconnect = wrapped;
  }
}

export async function silentCoinbaseConnect(connector, connect, parameters) {
  if (parameters?.isReconnecting) {
    const accounts = await connector.getAccounts();
    if (!accounts.length) throw new Error('No Coinbase session to restore');
    const chainId = await connector.getChainId();
    await attachRestoredProviderListeners(connector);
    return { accounts, chainId };
  }
  // A disconnected Base Account reports chain id 1. Drop that chain id on the
  // first connect so RainbowKit does not send wallet_switchEthereumChain.
  const accounts = await connector.getAccounts().catch(() => []);
  if (!accounts.length && parameters && Object.prototype.hasOwnProperty.call(parameters, 'chainId')) {
    const rest = { ...parameters };
    delete rest.chainId;
    return connect(rest);
  }
  return connect(parameters);
}

export function configureCoinbaseConnect(config) {
  for (const connector of config.connectors) {
    if (!opensCoinbasePrompt(connector) || connector.connect.__silentReconnect) continue;
    wrapConnectorDisconnect(connector);
    const connect = connector.connect.bind(connector);
    const silentConnect = (parameters) => silentCoinbaseConnect(connector, connect, parameters);
    silentConnect.__silentReconnect = true;
    connector.connect = silentConnect;
  }
}
