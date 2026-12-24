import { getWallets } from '@wallet-standard/app';

export const SOLANA_SIGN_AND_SEND_TRANSACTION = 'solana:signAndSendTransaction';
export const SOLANA_SIGN_TRANSACTION = 'solana:signTransaction';
export const SOLANA_SIGN_MESSAGE = 'solana:signMessage';

const recordedByWallet = new Map();

function featureRecord(features, name) {
  if (!features) return null;
  if (Array.isArray(features)) {
    return features.includes(name) ? { version: null, supportedTransactionVersions: null } : null;
  }
  if (typeof features !== 'object') return null;
  const entry = features[name];
  if (!entry || typeof entry !== 'object') return null;
  return entry;
}

function featureVersion(entry) {
  return entry && typeof entry.version === 'string' ? entry.version : null;
}

function transactionVersions(entry) {
  if (!entry || !Array.isArray(entry.supportedTransactionVersions)) return null;
  return entry.supportedTransactionVersions.slice();
}

// Reads advertised signing features only. Sign methods are never called.
export function detectWalletCapabilities(wallet) {
  const features = wallet && wallet.features;
  const signAndSend = featureRecord(features, SOLANA_SIGN_AND_SEND_TRANSACTION);
  const signTransaction = featureRecord(features, SOLANA_SIGN_TRANSACTION);
  const signMessage = featureRecord(features, SOLANA_SIGN_MESSAGE);
  return {
    name: String(wallet?.name || ''),
    signAndSendTransaction: Boolean(signAndSend),
    signTransaction: Boolean(signTransaction),
    signMessage: Boolean(signMessage),
    signAndSendTransactionVersion: featureVersion(signAndSend),
    signTransactionVersion: featureVersion(signTransaction),
    signMessageVersion: featureVersion(signMessage),
    signAndSendTransactionVersions: transactionVersions(signAndSend),
    signTransactionVersions: transactionVersions(signTransaction),
  };
}

export function resolveStandardWallet(wallet) {
  if (!wallet) return wallet;
  if (wallet.features && !Array.isArray(wallet.features) && typeof wallet.features === 'object') {
    return wallet;
  }
  const name = String(wallet.name || '');
  if (!name) return wallet;
  try {
    const match = getWallets().get().find((item) => item && item.name === name);
    return match || wallet;
  } catch {
    return wallet;
  }
}

export function recordWalletCapabilities(wallet) {
  const resolved = resolveStandardWallet(wallet);
  const capabilities = detectWalletCapabilities(resolved);
  if (capabilities.name) recordedByWallet.set(capabilities.name, capabilities);
  return capabilities;
}

export function recordConnectedWalletCapabilities(wallets) {
  const list = Array.isArray(wallets) ? wallets : [];
  const recorded = [];
  for (const wallet of list) {
    if (!wallet?.accounts?.length) continue;
    recorded.push(recordWalletCapabilities(wallet));
  }
  return recorded;
}

export function recordedWalletCapabilities(name) {
  if (name) return recordedByWallet.get(String(name)) || null;
  return [...recordedByWallet.values()];
}

export function clearRecordedWalletCapabilities() {
  recordedByWallet.clear();
}
