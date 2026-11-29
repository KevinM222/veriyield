// Phantom's in-app browser can register its Wallet Standard object before
// `accounts` is an array. @solana/react then calls `accounts.slice` while
// rendering and the exception replaces the page with the default error screen.
const guardedWallets = new WeakMap();

function readArray(read) {
  try {
    const value = read();
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function readFeatures(read) {
  try {
    const value = read();
    if (value && typeof value === 'object') return value;
  } catch {
    // Fall through to an empty feature map so discovery does not throw.
  }
  return {};
}

export function guardWallet(wallet) {
  if (!wallet || (typeof wallet !== 'object' && typeof wallet !== 'function')) return wallet;
  const existing = guardedWallets.get(wallet);
  if (existing) return existing;
  const proxy = new Proxy(wallet, {
    get(target, prop, receiver) {
      if (prop === 'accounts' || prop === 'chains') {
        return readArray(() => Reflect.get(target, prop, receiver));
      }
      if (prop === 'features') {
        return readFeatures(() => Reflect.get(target, prop, receiver));
      }
      try {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      } catch {
        return undefined;
      }
    },
  });
  guardedWallets.set(wallet, proxy);
  return proxy;
}

function wrapRegisterApi(api) {
  if (!api || typeof api.register !== 'function' || api.__veriyieldGuarded) return api;
  return {
    __veriyieldGuarded: true,
    register(...wallets) {
      return api.register(...wallets.map(guardWallet));
    },
  };
}

export function installWalletStandardGuard() {
  if (typeof window === 'undefined' || window.__veriyieldWalletGuard) return;
  window.__veriyieldWalletGuard = true;

  const originalAdd = window.addEventListener.bind(window);
  const originalDispatch = window.dispatchEvent.bind(window);

  window.addEventListener = function addEventListener(type, listener, options) {
    if (type !== 'wallet-standard:register-wallet' || typeof listener !== 'function') {
      return originalAdd(type, listener, options);
    }
    const wrapped = (event) => {
      const callback = event && event.detail;
      if (typeof callback !== 'function') return listener.call(this, event);
      const safeEvent = new Proxy(event, {
        get(target, prop, receiver) {
          if (prop === 'detail') return (api) => callback(wrapRegisterApi(api));
          return Reflect.get(target, prop, receiver);
        },
      });
      return listener.call(this, safeEvent);
    };
    return originalAdd(type, wrapped, options);
  };

  window.dispatchEvent = function dispatchEvent(event) {
    if (event && event.type === 'wallet-standard:app-ready' && event.detail && event.detail.register) {
      const detail = event.detail;
      try {
        Object.defineProperty(event, 'detail', {
          configurable: true,
          get() {
            return wrapRegisterApi(detail);
          },
        });
      } catch {
        // The register-wallet listener above still guards wallets that register later.
      }
    }
    return originalDispatch(event);
  };
}
