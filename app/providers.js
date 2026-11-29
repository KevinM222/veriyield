'use client';

import { WagmiProvider } from 'wagmi';
import { base, mainnet, arbitrum, optimism, polygon, avalanche } from 'wagmi/chains';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';

const queryClient = new QueryClient();

// A disconnected Base Account reports chain id 1. Ethereum is configured, so
// RainbowKit connects with chainId 1. The Coinbase window then runs the
// sign-in, the connection approval, and wallet_switchEthereumChain back to
// chain 1. Drop that chain id on the first connect so the switch is not sent.
// Reconnect still restores a stored session without opening the window.
function opensCoinbasePrompt(connector) {
  const rkId = connector.rkDetails?.id;
  return (
    connector.id === 'baseAccount'
    || connector.id === 'coinbaseWalletSDK'
    || rkId === 'base'
    || rkId === 'coinbase'
  );
}

function configureCoinbaseConnect(config) {
  for (const connector of config.connectors) {
    if (!opensCoinbasePrompt(connector) || connector.connect.__silentReconnect) continue;
    const connect = connector.connect.bind(connector);
    const silentConnect = async (parameters) => {
      if (parameters?.isReconnecting) {
        const accounts = await connector.getAccounts();
        if (!accounts.length) throw new Error('No Coinbase session to restore');
        const chainId = await connector.getChainId();
        return { accounts, chainId };
      }
      const accounts = await connector.getAccounts().catch(() => []);
      if (!accounts.length && parameters && Object.prototype.hasOwnProperty.call(parameters, 'chainId')) {
        const rest = { ...parameters };
        delete rest.chainId;
        return connect(rest);
      }
      return connect(parameters);
    };
    silentConnect.__silentReconnect = true;
    connector.connect = silentConnect;
  }
}

let config;

function getConfig() {
  if (config) return config;
  config = getDefaultConfig({
    appName: 'VeriYield',
    projectId: process.env.NEXT_PUBLIC_WC_PROJECT_ID,
    chains: [base, mainnet, arbitrum, optimism, polygon, avalanche],
    ssr: true,
  });
  configureCoinbaseConnect(config);
  return config;
}

export function Providers({ children }) {
  return (
    <WagmiProvider config={getConfig()}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider>
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
