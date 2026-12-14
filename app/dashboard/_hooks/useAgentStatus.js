"use client";

import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useReadContracts } from "wagmi";
import { agentStatusContracts, deriveAgentStatus } from "../_lib/agentStatus";
import { discoverKeeper, keeperLogClient } from "../_lib/readKeeper";
import { BASE_SEPOLIA_CHAIN_ID, readTestnetVaultDeployment } from "../_lib/vaultDeployments";
import { subscribeVaultReads } from "../_lib/vaultReads";

const REFETCH_MS = 20_000;
const KEEPER_REFETCH_MS = 60_000;

/**
 * Read-only Base Sepolia strategy, idle, reporter, allocator, and keeper views.
 * Other chains never issue these calls. The keeper address comes from
 * AllocatorSet logs, then vault() and allocators(keeper).
 */
export function useAgentStatus(chainId) {
  const gate = readTestnetVaultDeployment();
  const onSepolia = Number(chainId) === BASE_SEPOLIA_CHAIN_ID;
  const contracts = useMemo(
    () => (onSepolia ? agentStatusContracts(gate, BASE_SEPOLIA_CHAIN_ID) : []),
    [gate, onSepolia],
  );
  const enabled = contracts.length > 0;
  const { data, isError, isPlaceholderData, refetch } = useReadContracts({
    contracts,
    query: { enabled, refetchInterval: REFETCH_MS },
  });

  useEffect(() => subscribeVaultReads(() => {
    if (!enabled) return;
    void refetch();
  }), [enabled, refetch]);
  const keeperQuery = useQuery({
    queryKey: ["keeper-registration", gate.allocatorGuard, gate.vault],
    enabled,
    queryFn: () => discoverKeeper(keeperLogClient(), gate),
    refetchInterval: KEEPER_REFETCH_MS,
    staleTime: 30_000,
  });
  const keeper = useMemo(() => {
    if (!enabled) return { status: "none" };
    if (keeperQuery.isPending) return { status: "loading" };
    if (keeperQuery.isError) return { status: "unavailable" };
    return keeperQuery.data ?? { status: "none" };
  }, [enabled, keeperQuery.isPending, keeperQuery.isError, keeperQuery.data]);

  return useMemo(
    () => deriveAgentStatus({
      chainId,
      gate,
      isError,
      isPlaceholderData,
      data,
      now: Math.floor(Date.now() / 1000),
      keeper,
    }),
    [chainId, data, gate, isError, isPlaceholderData, keeper],
  );
}
