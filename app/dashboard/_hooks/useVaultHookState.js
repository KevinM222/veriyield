"use client";

import { useEffect, useMemo } from "react";
import { zeroAddress } from "viem";
import { useReadContracts } from "wagmi";
import { oracleDepositHookAbi, vaultStatusForChain } from "../_lib/vaultDeployments";
import { subscribeVaultReads } from "../_lib/vaultReads";

const REFETCH_MS = 30_000;

/**
 * Read OracleDepositHook view state only when a real address has been
 * published. Never issues a contract call for a null or zero address.
 */
export function useVaultHookState(chainId) {
  const deployment = vaultStatusForChain(chainId);
  const hookAddress = deployment.hookAddress;
  const contracts = useMemo(() => {
    if (!hookAddress || chainId == null) return [];
    const base = { address: hookAddress, abi: oracleDepositHookAbi, chainId };
    return [
      { ...base, functionName: "cap" },
      { ...base, functionName: "pausedUntil" },
      { ...base, functionName: "launchUnpaused" },
      { ...base, functionName: "VAULT" },
      { ...base, functionName: "available_deposit_limit", args: [zeroAddress] },
    ];
  }, [hookAddress, chainId]);

  const enabled = Boolean(hookAddress && contracts.length > 0);
  const { data, isError, isPlaceholderData, refetch } = useReadContracts({
    contracts,
    query: {
      enabled,
      refetchInterval: REFETCH_MS,
    },
  });

  useEffect(() => subscribeVaultReads(() => {
    if (!enabled) return;
    void refetch();
  }), [enabled, refetch]);

  return useMemo(() => {
    if (deployment.status !== "configured" || !hookAddress) {
      return { deployment, hook: null, enabled: false };
    }
    if (isPlaceholderData || (data == null && !isError)) {
      return { deployment, hook: { status: "loading" }, enabled: true };
    }
    if (isError || data == null) {
      return { deployment, hook: { status: "unavailable" }, enabled: true };
    }
    const pick = (index) => {
      const entry = data[index];
      return entry && entry.status === "success" ? entry.result : null;
    };
    return {
      deployment,
      enabled: true,
      hook: {
        status: "live",
        cap: pick(0),
        pausedUntil: pick(1),
        launchUnpaused: pick(2),
        vault: pick(3),
        availableDepositLimit: pick(4),
      },
    };
  }, [data, deployment, hookAddress, isError, isPlaceholderData]);
}
