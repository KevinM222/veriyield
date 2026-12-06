"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { agentStatusContracts, deriveAgentStatus } from "../_lib/agentStatus";
import { BASE_SEPOLIA_CHAIN_ID, readTestnetVaultDeployment } from "../_lib/vaultDeployments";

const REFETCH_MS = 20_000;

/**
 * Read-only Base Sepolia strategy, idle, reporter, and allocator views.
 * Other chains never issue these calls.
 */
export function useAgentStatus(chainId) {
  const gate = readTestnetVaultDeployment();
  const onSepolia = Number(chainId) === BASE_SEPOLIA_CHAIN_ID;
  const contracts = useMemo(
    () => (onSepolia ? agentStatusContracts(gate, BASE_SEPOLIA_CHAIN_ID) : []),
    [gate, onSepolia],
  );
  const enabled = contracts.length > 0;
  const { data, isError, isPlaceholderData } = useReadContracts({
    contracts,
    query: { enabled, refetchInterval: REFETCH_MS },
  });

  return useMemo(
    () => deriveAgentStatus({
      chainId,
      gate,
      isError,
      isPlaceholderData,
      data,
      now: Math.floor(Date.now() / 1000),
    }),
    [chainId, data, gate, isError, isPlaceholderData],
  );
}
