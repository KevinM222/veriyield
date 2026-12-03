'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { WagmiProvider, fallback, http, useChainId } from 'wagmi';
import { base, baseSepolia, mainnet, arbitrum, optimism, polygon, avalanche, robinhood } from 'wagmi/chains';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, getDefaultConfig } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import { configureCoinbaseConnect } from './coinbaseReconnect';
import { isSwitchMutation, switchNotice } from './dashboard/_lib/switchNotice';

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

function SwitchNoticeLine() {
  const chainId = useChainId();
  const seenChain = useRef(chainId);
  useEffect(() => {
    if (seenChain.current === chainId) return;
    seenChain.current = chainId;
    switchNotice.noteExternalChainChange();
  }, [chainId]);
  const notice = useSyncExternalStore(switchNotice.subscribe, switchNotice.getState, switchNotice.getState);
  if (!notice.text) return null;
  const error = notice.phase === 'error';
  return (
    <p
      id="switch-notice"
      role={error ? 'alert' : 'status'}
      aria-live={error ? 'assertive' : 'polite'}
      className="mx-auto max-w-7xl px-4 pt-3 text-sm text-amber-200"
    >
      {notice.text}
    </p>
  );
}

const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onMutate(_variables, mutation) {
      if (isSwitchMutation(mutation)) switchNotice.begin();
    },
    onError(error, _variables, _context, mutation) {
      if (isSwitchMutation(mutation)) switchNotice.fail(error);
    },
    onSuccess(_data, _variables, _context, mutation) {
      if (isSwitchMutation(mutation)) switchNotice.succeed();
    },
  }),
});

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
          <SwitchNoticeLine />
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
