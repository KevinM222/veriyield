'use client';

import { WagmiProvider } from 'wagmi';
import { base, mainnet, arbitrum, optimism, polygon, avalanche, baseSepolia, bsc } from 'wagmi/chains';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';

const config = getDefaultConfig({
  appName: 'VeriYield',
  projectId: 'YOUR_WALLETCONNECT_PROJECT_ID', // Replace with real ID from cloud.walletconnect.com for full network list
  chains: [base, mainnet, arbitrum, optimism, polygon, avalanche, baseSepolia, bsc],
  ssr: true,
});

const queryClient = new QueryClient();

export function Providers({ children }) {
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider>
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
