'use client';

import { WagmiProvider } from 'wagmi';
import { base, mainnet, arbitrum, optimism, polygon, avalanche } from 'wagmi/chains';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';

const queryClient = new QueryClient();

// Base Account and Coinbase Wallet open keys.coinbase.com inside connect().
// Wagmi's mount reconnect calls connect() for a stored session, which is what
// pops the Coinbase sign-in on load. Restore that session from the provider
// instead. Choosing the wallet in RainbowKit still uses the original connect().
function opensCoinbasePrompt(connector) {
  const rkId = connector.rkDetails?.id;
  return (
    connector.id === 'baseAccount'
    || connector.id === 'coinbaseWalletSDK'
    || rkId === 'base'
    || rkId === 'coinbase'
  );
}

function silenceCoinbaseReconnect(config) {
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
  silenceCoinbaseReconnect(config);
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
