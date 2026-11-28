'use client';

import { WagmiProvider } from 'wagmi';
import { base, mainnet, arbitrum, optimism, polygon, avalanche } from 'wagmi/chains';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';

const config = getDefaultConfig({
  appName: 'VeriYield',
  projectId: process.env.NEXT_PUBLIC_WC_PROJECT_ID,
  chains: [base, mainnet, arbitrum, optimism, polygon, avalanche],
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
