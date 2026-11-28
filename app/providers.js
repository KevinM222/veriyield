'use client';

import { WagmiProvider } from 'wagmi';
import { base, mainnet, arbitrum, optimism, polygon, avalanche } from 'wagmi/chains';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig, connectorsForWallets } from '@rainbow-me/rainbowkit';
import { rainbowWallet, metaMaskWallet, coinbaseWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets';
import '@rainbow-me/rainbowkit/styles.css';

const connectors = connectorsForWallets(
  [
    {
      groupName: 'Recommended',
      wallets: [
        rainbowWallet,
        {
          ...coinbaseWallet,
          name: 'Coinbase Wallet',
          shortName: 'Coinbase',
        },
        metaMaskWallet,
        walletConnectWallet,
      ],
    },
  ],
  {
    appName: 'VeriYield',
    projectId: 'YOUR_WALLETCONNECT_PROJECT_ID',
  }
);

const config = getDefaultConfig({
  appName: 'VeriYield',
  projectId: 'YOUR_WALLETCONNECT_PROJECT_ID',
  chains: [base, mainnet, arbitrum, optimism, polygon, avalanche],
  connectors,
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
