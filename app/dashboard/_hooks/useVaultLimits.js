"use client";

import { useEffect, useMemo } from "react";
import { zeroAddress } from "viem";
import { useReadContracts } from "wagmi";
import { subscribeVaultReads } from "../_lib/vaultReads";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import { selectVaultLimits } from "../_lib/vaultLimits";
import { BASE_SEPOLIA_CHAIN_ID, isConfiguredAddress, readTestnetVaultDeployment } from "../_lib/vaultDeployments";

const vaultAbi = [
  {
    type: "function",
    name: "totalAssets",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "minimum_total_idle",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
];

const hookAbi = [
  {
    type: "function",
    name: "cap",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "available_deposit_limit",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
];

const guardAbi = [
  {
    type: "function",
    name: "minIdleBps",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "epochMoveBps",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "cooldown",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
];

function asBigint(entry) {
  return entry && entry.status === "success" && typeof entry.result === "bigint" ? entry.result : null;
}

export function useVaultLimits(chainId) {
  const gate = readTestnetVaultDeployment();
  const guard = isConfiguredAddress(baseSepoliaManifest.allocatorGuard) ? baseSepoliaManifest.allocatorGuard : null;
  const enabled = Boolean(
    gate.enabled
    && gate.vault
    && gate.hook
    && guard
    && Number(chainId) === BASE_SEPOLIA_CHAIN_ID,
  );
  const contracts = useMemo(() => {
    if (!enabled) return [];
    return [
      { address: gate.hook, abi: hookAbi, chainId: BASE_SEPOLIA_CHAIN_ID, functionName: "cap" },
      {
        address: gate.hook,
        abi: hookAbi,
        chainId: BASE_SEPOLIA_CHAIN_ID,
        functionName: "available_deposit_limit",
        args: [zeroAddress],
      },
      { address: gate.vault, abi: vaultAbi, chainId: BASE_SEPOLIA_CHAIN_ID, functionName: "totalAssets" },
      { address: gate.vault, abi: vaultAbi, chainId: BASE_SEPOLIA_CHAIN_ID, functionName: "minimum_total_idle" },
      { address: guard, abi: guardAbi, chainId: BASE_SEPOLIA_CHAIN_ID, functionName: "minIdleBps" },
      { address: guard, abi: guardAbi, chainId: BASE_SEPOLIA_CHAIN_ID, functionName: "epochMoveBps" },
      { address: guard, abi: guardAbi, chainId: BASE_SEPOLIA_CHAIN_ID, functionName: "cooldown" },
    ];
  }, [enabled, gate.hook, gate.vault, guard]);

  const { data, isError, isPlaceholderData, refetch } = useReadContracts({
    contracts,
    query: { enabled, refetchInterval: 30_000 },
  });

  useEffect(() => subscribeVaultReads(() => {
    if (!enabled) return;
    void refetch();
  }), [enabled, refetch]);
  const pending = enabled && (Boolean(isPlaceholderData) || !Array.isArray(data));
  const failed = enabled && Boolean(isError) && !Array.isArray(data) && !isPlaceholderData;
  return selectVaultLimits({
    enabled,
    pending,
    failed,
    cap: asBigint(data?.[0]),
    remaining: asBigint(data?.[1]),
    totalAssets: asBigint(data?.[2]),
    minimumIdle: asBigint(data?.[3]),
    minIdleBps: asBigint(data?.[4]),
    epochMoveBps: asBigint(data?.[5]),
    cooldown: asBigint(data?.[6]),
  });
}
