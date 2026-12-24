import { detectWalletCapabilities } from './walletCapabilities';
import { normalizeTxVersion, walletSupportedVersions } from './txVersion';
import { clientTxSigningEnabled } from './txSigningFlag';

export const SIGN_AND_SEND = 'signAndSendTransaction';
export const SIGN_THEN_SEND = 'signThenSend';

function pathSupportsVersion(capabilities, path, version) {
  const wanted = normalizeTxVersion(version);
  if (wanted == null) return false;
  const listed = path === SIGN_AND_SEND
    ? capabilities.signAndSendTransactionVersions
    : capabilities.signTransactionVersions;
  if (Array.isArray(listed) && listed.length > 0) {
    return listed.some((item) => normalizeTxVersion(item) === wanted);
  }
  const supported = walletSupportedVersions(capabilities);
  return supported.has(wanted);
}

// Prefer the wallet sending the transaction itself when it advertises that
// feature for this message version. Otherwise sign locally and send through
// the server send RPC.
export function chooseSignPath(capabilities, messageVersion = 0) {
  const caps = capabilities && typeof capabilities === 'object'
    ? capabilities
    : detectWalletCapabilities(capabilities);
  if (caps.signAndSendTransaction && pathSupportsVersion(caps, SIGN_AND_SEND, messageVersion)) {
    return { ok: true, path: SIGN_AND_SEND };
  }
  if (caps.signTransaction && pathSupportsVersion(caps, SIGN_THEN_SEND, messageVersion)) {
    return { ok: true, path: SIGN_THEN_SEND };
  }
  return { ok: false, path: null, error: 'This wallet cannot sign the prepared transaction.' };
}

export function signingPathBlocked() {
  return !clientTxSigningEnabled();
}
