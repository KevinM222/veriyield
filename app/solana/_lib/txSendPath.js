// Gated sign-and-send path. The UI does not import this module.
// While the client flag is off, wallet sign methods are never called.

import { detectWalletCapabilities, resolveStandardWallet } from './walletCapabilities';
import { clientTxSigningEnabled } from './txSigningFlag';
import { chooseSignPath, SIGN_AND_SEND, SIGN_THEN_SEND } from './txSignPath';
import { decodeTransactionError } from './txErrors';
import { SOLANA_MAINNET_CHAIN } from './tokens';

function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function feature(wallet, name) {
  const features = wallet?.features;
  if (!features || typeof features !== 'object' || Array.isArray(features)) return null;
  return features[name] || null;
}

export async function sendSignedTransaction(wire) {
  if (!clientTxSigningEnabled()) {
    return { ok: false, error: 'signing disabled' };
  }
  const response = await fetch('/api/solana-send', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ transaction: wire }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) {
    return { ok: false, error: typeof body?.error === 'string' ? body.error : 'unavailable' };
  }
  return { ok: true, signature: body.signature };
}

export async function signAndSendPreparedTransaction({
  wallet,
  account,
  transaction,
  messageVersion = 0,
} = {}) {
  if (!clientTxSigningEnabled()) {
    return { ok: false, error: 'signing disabled' };
  }
  const resolved = resolveStandardWallet(wallet);
  const capabilities = detectWalletCapabilities(resolved);
  const choice = chooseSignPath(capabilities, messageVersion);
  if (!choice.ok) return { ok: false, error: choice.error };

  try {
    if (choice.path === SIGN_AND_SEND) {
      const method = feature(resolved, 'solana:signAndSendTransaction')?.signAndSendTransaction;
      if (typeof method !== 'function') return { ok: false, error: 'This wallet cannot sign the prepared transaction.' };
      const result = await method.call(feature(resolved, 'solana:signAndSendTransaction'), {
        account,
        chain: SOLANA_MAINNET_CHAIN,
        transaction,
      });
      const first = Array.isArray(result) ? result[0] : result;
      return { ok: true, path: SIGN_AND_SEND, signature: first?.signature || null };
    }

    const method = feature(resolved, 'solana:signTransaction')?.signTransaction;
    if (typeof method !== 'function') return { ok: false, error: 'This wallet cannot sign the prepared transaction.' };
    const signed = await method.call(feature(resolved, 'solana:signTransaction'), {
      account,
      chain: SOLANA_MAINNET_CHAIN,
      transaction,
    });
    const first = Array.isArray(signed) ? signed[0] : signed;
    const wire = first?.signedTransaction;
    if (!wire) return { ok: false, error: 'The wallet did not return a signed transaction.' };
    const sent = await sendSignedTransaction(
      typeof wire === 'string' ? wire : bytesToBase64(wire),
    );
    if (!sent.ok) return sent;
    return { ok: true, path: SIGN_THEN_SEND, signature: sent.signature };
  } catch (caught) {
    return { ok: false, error: decodeTransactionError(caught?.message || caught) };
  }
}
