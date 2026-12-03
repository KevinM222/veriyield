export function walletOpenMessage(walletKey) {
  if (walletKey === 'phantom') return 'Opened in Phantom. Connecting your wallet…';
  if (walletKey === 'solflare') return 'Opened in Solflare. Connecting your wallet…';
  return 'Opened in the wallet app. Connecting…';
}

export function walletReconnectMessage(walletKey) {
  if (walletKey === 'phantom') return 'Back in Phantom. Reconnecting…';
  if (walletKey === 'solflare') return 'Back in Solflare. Reconnecting…';
  return 'Back in the wallet app. Reconnecting…';
}

export function noWalletMessage() {
  return 'No wallet was found in this browser. Open this page in Phantom or Solflare to connect.';
}
