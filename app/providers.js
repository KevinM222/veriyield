'use client';

import { WagmiProvider, fallback, http } from 'wagmi';
import { base, baseSepolia, mainnet, arbitrum, optimism, polygon, avalanche, robinhood } from 'wagmi/chains';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';

// Official public RPC. viem also lists a third-party OrdoFi URL; this app does not use it.
const ROBINHOOD_PUBLIC_RPC = 'https://rpc.mainnet.chain.robinhood.com';

function configuredRobinhoodRpc() {
  const value = process.env.NEXT_PUBLIC_ROBINHOOD_RPC_URL?.trim();
  if (!value || !value.startsWith('https://') || value === ROBINHOOD_PUBLIC_RPC) return '';
  return value;
}

const robinhoodRpc = configuredRobinhoodRpc();

// RainbowKit 2.2.11 has no built-in icon for chain 4663. This is a plain mark, not the Robinhood logo.
const robinhoodIconUrl = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#111"/><text x="16" y="21" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="15" font-weight="700" fill="#C8F542">R</text></svg>',
)}`;

const robinhoodChain = {
  ...robinhood,
  rpcUrls: {
    default: {
      http: robinhoodRpc ? [robinhoodRpc, ROBINHOOD_PUBLIC_RPC] : [ROBINHOOD_PUBLIC_RPC],
    },
  },
  iconUrl: robinhoodIconUrl,
  iconBackground: '#111111',
};

const chains = [base, mainnet, arbitrum, optimism, polygon, avalanche, robinhoodChain, baseSepolia];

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
    chains,
    // Same http() default RainbowKit uses for the existing chains. Robinhood is pinned to the
    // official public RPC, with an optional https RPC tried first.
    transports: Object.fromEntries(chains.map((chain) => [
      chain.id,
      chain.id === robinhood.id && robinhoodRpc
        ? fallback([http(robinhoodRpc), http(ROBINHOOD_PUBLIC_RPC)])
        : http(),
    ])),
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
