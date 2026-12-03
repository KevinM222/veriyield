"use client";

import { useMemo } from "react";
import { useChainlinkPrices } from "./useChainlinkPrices";
import { useVaultAccounting } from "./useVaultAccounting";
import { useVaultHookState } from "./useVaultHookState";
import { BASE_SEPOLIA_CHAIN_ID } from "../_lib/vaultActions";

function updatedAt(quote) {
  if (quote?.updatedAt == null) return undefined;
  const numeric = Number(quote.updatedAt);
  if (!Number.isFinite(numeric)) return undefined;
  return BigInt(Math.trunc(numeric));
}

/**
 * Facts for the maxDeposit == 0 copy. Null until the hook, the USDC/USD
 * round, and totalAssets have settled, so the panel does not guess.
 */
export function useDepositLimitReason({ chainId, active }) {
  const onSepolia = chainId === BASE_SEPOLIA_CHAIN_ID;
  const { hook, enabled } = useVaultHookState(onSepolia ? chainId : undefined);
  const prices = useChainlinkPrices(onSepolia ? chainId : undefined);
  const accounting = useVaultAccounting(onSepolia ? chainId : undefined);

  return useMemo(() => {
    if (!active || !onSepolia) return null;
    if (!enabled || hook?.status !== "live") return null;
    if (prices.status !== "ready") return null;
    if (accounting.status === "loading") return null;
    return {
      pausedUntil: typeof hook.pausedUntil === "bigint" ? hook.pausedUntil : undefined,
      nowSeconds: BigInt(Math.floor(Date.now() / 1000)),
      feedUpdatedAt: updatedAt(prices.usdcUsd),
      cap: typeof hook.cap === "bigint" ? hook.cap : undefined,
      totalAssets: typeof accounting.totalAssets === "bigint" ? accounting.totalAssets : undefined,
    };
  }, [accounting, active, enabled, hook, onSepolia, prices]);
}
