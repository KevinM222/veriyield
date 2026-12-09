"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import {
  BLOCKS_PER_SECOND,
  HISTORY_OFFSETS_SECONDS,
  buildPriceSeries,
  formatRealizedReturn,
  performanceView,
} from "../_lib/vaultHistory";
import { BASE_SEPOLIA_CHAIN_ID, readTestnetVaultDeployment } from "../_lib/vaultDeployments";

const priceAbi = [
  {
    type: "function",
    name: "pricePerShare",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
];

/**
 * Price per share at a few past blocks. No checkpoint contract is assumed.
 * A failed block is skipped. Two points at least 12 hours apart are a series.
 */
export async function readPriceSamples(client, vault, headNumber) {
  const samples = [];
  for (const seconds of HISTORY_OFFSETS_SECONDS) {
    const back = BigInt(seconds) * BLOCKS_PER_SECOND;
    const number = headNumber > back ? headNumber - back : null;
    if (number == null) continue;
    try {
      const block = await client.getBlock({ blockNumber: number });
      const pps = await client.readContract({
        address: vault,
        abi: priceAbi,
        functionName: "pricePerShare",
        blockNumber: number,
      });
      if (typeof pps === "bigint" && typeof block?.timestamp === "bigint") {
        samples.push({ pps, timestamp: block.timestamp });
      }
    } catch {
      // That block has no vault state. Later blocks can still form a window.
    }
  }
  return samples;
}

export function useVaultHistory(chainId) {
  const gate = readTestnetVaultDeployment();
  const enabled = Boolean(gate.enabled && gate.vault && Number(chainId) === BASE_SEPOLIA_CHAIN_ID);
  const client = usePublicClient({ chainId: BASE_SEPOLIA_CHAIN_ID });
  const query = useQuery({
    queryKey: ["vault-price-history", gate.vault],
    enabled: Boolean(enabled && client),
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async () => {
      const head = await client.getBlock({ blockTag: "latest" });
      if (typeof head?.number !== "bigint") throw new Error("missing head");
      const samples = await readPriceSamples(client, gate.vault, head.number);
      return buildPriceSeries(samples);
    },
  });

  if (!enabled) return { view: performanceView({ enabled: false }), returnText: "" };
  if (query.isPending) {
    const view = performanceView({ enabled: true, status: "loading" });
    return { view, returnText: "Realized vault return …" };
  }
  if (query.isError) {
    const view = performanceView({ enabled: true, status: "unavailable" });
    return { view, returnText: view.returnText };
  }
  const series = query.data;
  const view = performanceView({ enabled: true, status: series?.status, series });
  return { view, returnText: view.returnText || formatRealizedReturn(series) };
}
