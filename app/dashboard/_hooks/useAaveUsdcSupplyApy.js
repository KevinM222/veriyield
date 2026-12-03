"use client";

import { useMemo } from "react";
import { useReadContract } from "wagmi";
import {
  aavePoolReserveAbi,
  aaveProtocolDataProviderAbi,
  aaveUsdcMarket,
  formatApyPercent,
  rayToSupplyApy,
  unpackLiquidityRate,
  unpackPoolLiquidityRate,
} from "../_lib/aaveV3";

const REFETCH_MS = 30_000;

function queryChainId(queryKey) {
  const params = queryKey?.[1];
  if (!params || typeof params !== "object") return undefined;
  return params.chainId;
}

/**
 * Live Aave V3 USDC supply APY for the active chain. Sourced from the
 * official Pool data provider (liquidityRate), never from Chainlink.
 * Does not invent a rate when the market is missing or the read fails.
 */
export function useAaveUsdcSupplyApy(chainId) {
  const market = aaveUsdcMarket(chainId);
  const poolBacked = Boolean(market && !market.dataProvider && market.pool);
  const readAddress = market?.dataProvider || market?.pool;
  const { data, isError, isPlaceholderData, isFetching, queryKey } = useReadContract({
    address: readAddress,
    abi: poolBacked ? aavePoolReserveAbi : aaveProtocolDataProviderAbi,
    functionName: "getReserveData",
    args: market ? [market.usdc] : undefined,
    chainId: chainId ?? undefined,
    query: {
      enabled: Boolean(market && readAddress && chainId != null),
      refetchInterval: REFETCH_MS,
    },
  });

  const readChainId = queryChainId(queryKey);
  const settled = Boolean(
    market
    && readChainId === chainId
    && !isPlaceholderData
    && (isError || data != null || !isFetching),
  );

  return useMemo(() => {
    if (chainId == null) {
      return { status: "unavailable", text: "Aave V3 USDC supply rate unavailable" };
    }
    if (!market) {
      return { status: "none", text: "Aave V3 USDC is not deployed on this network" };
    }
    if (!settled) {
      return { status: "loading", text: "Aave V3 USDC supply rate …", market };
    }
    if (isError || data == null) {
      return { status: "unavailable", text: "Aave V3 USDC supply rate unavailable", market };
    }
    const liquidityRate = poolBacked ? unpackPoolLiquidityRate(data) : unpackLiquidityRate(data);
    const apy = rayToSupplyApy(liquidityRate);
    const display = formatApyPercent(apy);
    if (display == null) {
      return { status: "unavailable", text: "Aave V3 USDC supply rate unavailable", market };
    }
    return {
      status: "live",
      text: `Aave V3 USDC supply rate (live) ${display}`,
      display,
      apy,
      liquidityRate,
      market,
    };
  }, [chainId, data, isError, market, poolBacked, settled]);
}
