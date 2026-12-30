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

export function noWalletMessage({ androidChrome = false, installedWallet = false } = {}) {
  if (androidChrome && installedWallet) {
    return 'To connect, tap Use Installed Wallet, or open this page in Phantom or Solflare.';
  }
  if (androidChrome) {
    return 'No wallet was found in this browser. Use an installed wallet, or open this page in Phantom or Solflare to connect.';
  }
  return 'No wallet was found in this browser. Tap Phantom or Solflare to open this page in that wallet. If the wallet is already installed, that tap opens the app. If it is not installed, the wallet site opens instead.';
}
