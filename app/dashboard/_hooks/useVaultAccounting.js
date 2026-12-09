"use client";

import { useEffect, useMemo } from "react";
import { useReadContracts } from "wagmi";
import { BASE_SEPOLIA_CHAIN_ID, testnetVaultGate } from "../_lib/vaultActions";
import { subscribeVaultReads } from "../_lib/vaultReads";
import {
  accountingContracts,
  formatAccountingReads,
} from "../_lib/vaultAccounting";

const REFETCH_MS = 20_000;

/**
 * Vault-level reads on the live TestnetVault. pricePerShare and totalAssets
 * are requested in the same batch as convertToAssets(1 share).
 */
export function useVaultAccounting(chainId) {
  const gate = testnetVaultGate();
  const enabled = Boolean(gate.enabled && gate.vault && chainId === BASE_SEPOLIA_CHAIN_ID);
  const contracts = useMemo(
    () => (enabled ? accountingContracts(gate.vault, BASE_SEPOLIA_CHAIN_ID) : []),
    [enabled, gate.vault],
  );
  const { data, isError, isPlaceholderData, refetch } = useReadContracts({
    contracts,
    query: { enabled, refetchInterval: REFETCH_MS },
  });

  useEffect(() => subscribeVaultReads(() => {
    if (!enabled) return;
    void refetch();
  }), [enabled, refetch]);
  const pending = enabled && (Boolean(isPlaceholderData) || !Array.isArray(data));
  const failed = enabled && Boolean(isError) && !Array.isArray(data) && !isPlaceholderData;

  return useMemo(
    () => formatAccountingReads({ enabled, pending, failed, data }),
    [data, enabled, failed, pending],
  );
}
