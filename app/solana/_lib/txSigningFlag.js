// Hard-off signing gate. Both flags default to off when the env var is unset.
// A send or sign path is allowed only when the matching flag is exactly "true".

export const SERVER_TX_SIGNING_FLAG = 'SOLANA_TX_SIGNING_ENABLED';
export const CLIENT_TX_SIGNING_FLAG = 'NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED';

function flagIsOn(name) {
  const raw = process.env[name];
  return typeof raw === 'string' && raw.trim() === 'true';
}

export function serverTxSigningEnabled() {
  return flagIsOn(SERVER_TX_SIGNING_FLAG);
}

export function clientTxSigningEnabled() {
  return flagIsOn(CLIENT_TX_SIGNING_FLAG);
}

export function txSigningEnabled() {
  return serverTxSigningEnabled() && clientTxSigningEnabled();
}
