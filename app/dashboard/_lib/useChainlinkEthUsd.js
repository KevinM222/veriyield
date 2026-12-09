'use client';

import { useReadContract } from 'wagmi';
import { ethUsdStaleAfterMs } from './chainlinkFeeds';
import {
  AGGREGATOR_V3_ABI,
  PRICE_REFETCH_MS,
  STALE_AFTER_MS,
  ethUsdLine,
  feedForChain,
  networkPriceFeedLine,
  readDecimals,
  readRoundFields,
} from './chainlinkEthUsd';

function queryChainId(queryKey) {
  const params = queryKey?.[1];
  if (!params || typeof params !== 'object') return undefined;
  return params.chainId;
}

function sameChain(query, chainId) {
  return queryChainId(query.queryKey) === chainId && !query.isPlaceholderData;
}

export function useChainlinkEthUsd(chainId, connected) {
  const feed = connected ? feedForChain(chainId) : null;
  const enabled = Boolean(feed);
  const round = useReadContract({
    abi: AGGREGATOR_V3_ABI,
    address: feed || undefined,
    functionName: 'latestRoundData',
    chainId: enabled ? chainId : undefined,
    query: {
      enabled,
      refetchInterval: PRICE_REFETCH_MS,
    },
  });
  const decimalsQuery = useReadContract({
    abi: AGGREGATOR_V3_ABI,
    address: feed || undefined,
    functionName: 'decimals',
    chainId: enabled ? chainId : undefined,
    query: {
      enabled,
      refetchInterval: PRICE_REFETCH_MS,
    },
  });

  const roundFields = sameChain(round, chainId) ? readRoundFields(round.data) : null;
  const decimals = sameChain(decimalsQuery, chainId) ? readDecimals(decimalsQuery.data) : null;
  const ready = Boolean(roundFields && decimals != null);
  const failed = enabled && (
    (round.isError && !roundFields)
    || (decimalsQuery.isError && decimals == null)
  );

  return ethUsdLine({
    connected: Boolean(connected),
    chainId,
    answer: ready ? roundFields.answer : null,
    decimals: ready ? decimals : null,
    updatedAt: ready ? roundFields.updatedAt : null,
    failed,
    nowMs: Date.now(),
    staleAfterMs: ethUsdStaleAfterMs(chainId) ?? STALE_AFTER_MS,
  });
}

export function ChainlinkEthUsdLine({ chainId, connected, usdcPeg }) {
  const eth = useChainlinkEthUsd(chainId, connected);
  const view = networkPriceFeedLine({
    chainId,
    connected,
    ethLine: eth,
    usdcPeg,
  });
  const announce = view.status !== 'live';
  return (
    <p
      className="text-sm text-gray-300 mt-2"
      role={announce ? 'status' : undefined}
      aria-live={announce ? 'polite' : undefined}
    >
      {view.text}
    </p>
  );
}
