import { getWallets } from '@wallet-standard/app';
import { getOrCreateUiWalletAccountForStandardWalletAccount } from '@wallet-standard/ui-registry';
import { installWalletStandardGuard } from './guardWalletStandard';
import { isSolanaMainnetChain, pickMainnetAccount } from './mobileWallet';
import { SOLANA_MAINNET_CHAIN } from './tokens';

const INJECTED = [
  {
    key: 'phantom',
    name: 'Phantom',
    test: (name) => /^phantom\b/i.test(name),
    readProvider() {
      try {
        return window.phantom?.solana || null;
      } catch {
        return null;
      }
    },
  },
  {
    key: 'solflare',
    name: 'Solflare',
    test: (name) => /^solflare\b/i.test(name),
    readProvider() {
      try {
        return window.solflare || null;
      } catch {
        return null;
      }
    },
  },
];

const legacyByKey = new Map();

function usableStandardWallet(wallet) {
  try {
    const features = wallet.features;
    return Array.isArray(wallet.chains)
      && wallet.chains.some((chain) => isSolanaMainnetChain(chain))
      && features
      && typeof features === 'object'
      && typeof features['standard:connect']?.connect === 'function';
  } catch {
    return false;
  }
}

function addressFromKey(key) {
  if (!key) return '';
  if (typeof key === 'string') return key;
  try {
    if (typeof key.toBase58 === 'function') return key.toBase58();
  } catch {
    // Fall through to toString.
  }
  try {
    if (typeof key.toString === 'function') {
      const text = key.toString();
      if (text && text !== '[object Object]') return text;
    }
  } catch {
    return '';
  }
  return '';
}

export function bytesFromKey(key) {
  try {
    if (!key || typeof key.toBytes !== 'function') return null;
    const bytes = key.toBytes();
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return null;
    if (bytes.every((byte) => byte === 0)) return null;
    return bytes;
  } catch {
    return null;
  }
}

function createLegacyWallet(spec) {
  const listeners = new Set();
  const wallet = {
    version: '1.0.0',
    name: spec.name,
    icon: '',
    chains: [SOLANA_MAINNET_CHAIN],
    accounts: [],
    features: {
      'standard:connect': {
        version: '1.0.0',
        connect: async () => {
          const provider = spec.readProvider();
          if (!provider || typeof provider.connect !== 'function') return { accounts: [] };
          const result = await provider.connect();
          const key = result?.publicKey || provider.publicKey;
          const address = addressFromKey(key);
          const publicKey = bytesFromKey(key);
          if (!address || !publicKey) return { accounts: [] };
          const account = {
            address,
            publicKey,
            chains: [SOLANA_MAINNET_CHAIN],
            features: [],
          };
          wallet.accounts = [account];
          for (const listener of listeners) listener({ accounts: wallet.accounts });
          return { accounts: wallet.accounts };
        },
      },
      'standard:disconnect': {
        version: '1.0.0',
        disconnect: async () => {
          const provider = spec.readProvider();
          try {
            if (provider && typeof provider.disconnect === 'function') await provider.disconnect();
          } catch {
            // Clear the local account even if the provider stays authorized.
          }
          wallet.accounts = [];
          for (const listener of listeners) listener({ accounts: wallet.accounts });
        },
      },
      'standard:events': {
        version: '1.0.0',
        on(event, listener) {
          if (event !== 'change') return () => {};
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  };
  return wallet;
}

export function registerLegacyInjectedWallets() {
  if (typeof window === 'undefined') return;
  installWalletStandardGuard();
  const { get, register } = getWallets();
  const current = get();
  for (const spec of INJECTED) {
    const existing = legacyByKey.get(spec.key);
    const realWallet = current.some((wallet) => (
      wallet !== existing?.wallet
      && spec.test(wallet.name || '')
      && usableStandardWallet(wallet)
    ));
    if (realWallet) {
      if (existing?.unregister) {
        try {
          existing.unregister();
        } catch {
          // The session still uses the wallet Phantom registered itself.
        }
        legacyByKey.delete(spec.key);
      }
      continue;
    }
    if (existing) continue;
    const provider = spec.readProvider();
    if (!provider || typeof provider.connect !== 'function') continue;
    const wallet = createLegacyWallet(spec);
    const unregister = register(wallet);
    legacyByKey.set(spec.key, { wallet, unregister });
  }
}

export async function connectLegacyInjected(walletKey) {
  registerLegacyInjectedWallets();
  const spec = INJECTED.find((item) => item.key === walletKey);
  if (!spec) return null;
  const { get } = getWallets();
  const wallet = get().find((item) => spec.test(item.name || '') && usableStandardWallet(item));
  if (!wallet) return null;
  const result = await wallet.features['standard:connect'].connect({ chains: [SOLANA_MAINNET_CHAIN] });
  const accounts = (result?.accounts || []).map((account) => (
    getOrCreateUiWalletAccountForStandardWalletAccount(wallet, account)
  ));
  return pickMainnetAccount(accounts);
}
