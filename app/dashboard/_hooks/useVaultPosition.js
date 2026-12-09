"use client";

import { useEffect, useMemo } from "react";
import { useReadContracts } from "wagmi";
import { BASE_SEPOLIA_CHAIN_ID } from "../_lib/vaultDeployments";
import { testnetVaultGate } from "../_lib/vaultActions";
import { subscribeVaultReads } from "../_lib/vaultReads";
import {
  derivePositionLines,
  positionAssetsContract,
  positionContracts,
} from "../_lib/vaultLiveFacts";

function successBigint(entry) {
  return entry && entry.status === "success" && typeof entry.result === "bigint" ? entry.result : null;
}

/**
 * Read-only Base Sepolia position: shares, convertToAssets, and maxWithdraw.
 * No allowance or write path.
 */
export function useVaultPosition(chainId, address, connected) {
  const gate = testnetVaultGate();
  const canRead = Boolean(
    gate.enabled
    && gate.vault
    && connected
    && address
    && Number(chainId) === BASE_SEPOLIA_CHAIN_ID,
  );
  const contracts = useMemo(
    () => (canRead ? positionContracts({ vault: gate.vault, account: address, chainId: BASE_SEPOLIA_CHAIN_ID }) : []),
    [address, canRead, gate.vault],
  );
  const { data, isError, isPlaceholderData, refetch } = useReadContracts({
    contracts,
    query: { enabled: canRead, refetchInterval: 20_000 },
  });
  const sharesPending = canRead && (Boolean(isPlaceholderData) || !Array.isArray(data));
  const sharesFailed = canRead && Boolean(isError) && !Array.isArray(data) && !isPlaceholderData;
  const shares = !sharesPending && !sharesFailed ? successBigint(data?.[0]) : null;
  const maxWithdraw = !sharesPending && !sharesFailed ? successBigint(data?.[1]) : null;
  const assetCalls = useMemo(
    () => (canRead && shares != null
      ? positionAssetsContract({ vault: gate.vault, shares, chainId: BASE_SEPOLIA_CHAIN_ID })
      : []),
    [canRead, gate.vault, shares],
  );
  const assetsQuery = useReadContracts({
    contracts: assetCalls,
    query: { enabled: assetCalls.length > 0, refetchInterval: 20_000 },
  });
  const assetsPending = shares != null && (Boolean(assetsQuery.isPlaceholderData) || !Array.isArray(assetsQuery.data));
  const assetsFailed = shares != null && Boolean(assetsQuery.isError) && !Array.isArray(assetsQuery.data) && !assetsQuery.isPlaceholderData;
  const assets = !assetsPending && !assetsFailed ? successBigint(assetsQuery.data?.[0]) : null;
  const refetchAssets = assetsQuery.refetch;

  useEffect(() => subscribeVaultReads(() => {
    if (!canRead) return;
    void refetch();
    void refetchAssets();
  }), [canRead, refetch, refetchAssets]);

  return derivePositionLines({
    connected: Boolean(connected && Number(chainId) === BASE_SEPOLIA_CHAIN_ID),
    pendingShares: sharesPending,
    failedShares: sharesFailed || (!sharesPending && !sharesFailed && canRead && shares == null),
    shares,
    pendingAssets: sharesPending || assetsPending,
    failedAssets: sharesFailed || assetsFailed || (!sharesPending && !assetsPending && canRead && shares != null && assets == null),
    assets,
    pendingWithdraw: sharesPending,
    failedWithdraw: sharesFailed || (!sharesPending && !sharesFailed && canRead && maxWithdraw == null),
    maxWithdraw,
  });
}
