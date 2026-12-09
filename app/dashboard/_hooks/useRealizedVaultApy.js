"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { BASE_SEPOLIA_CHAIN_ID } from "../_lib/vaultDeployments";
import { testnetVaultGate } from "../_lib/vaultActions";
import {
  NO_REALIZED_APY,
  REALIZED_APY_UNREADABLE,
  formatRealizedApy,
  publishedVaultLens,
  realizedApyContracts,
} from "../_lib/vaultLiveFacts";

/**
 * Realized APY comes from VaultLens.apy when that address is in the manifest.
 * With no published lens, the vault's current price per share is not a rate.
 */
export function useRealizedVaultApy(chainId) {
  const gate = testnetVaultGate();
  const lens = publishedVaultLens().lens;
  const enabled = Boolean(
    gate.enabled
    && gate.vault
    && lens
    && Number(chainId) === BASE_SEPOLIA_CHAIN_ID,
  );
  const contracts = useMemo(
    () => (enabled ? realizedApyContracts({ lens, vault: gate.vault, chainId: BASE_SEPOLIA_CHAIN_ID }) : []),
    [enabled, gate.vault, lens],
  );
  const { data, isError, isPlaceholderData } = useReadContracts({
    contracts,
    query: { enabled, refetchInterval: 60_000 },
  });

  if (Number(chainId) !== BASE_SEPOLIA_CHAIN_ID || !gate.enabled) return "";
  if (!lens) return NO_REALIZED_APY;
  if (!enabled) return NO_REALIZED_APY;
  if (Boolean(isPlaceholderData) || !Array.isArray(data)) return "Realized vault APY …";
  if (isError || data[0]?.status !== "success") return REALIZED_APY_UNREADABLE;
  return formatRealizedApy(data[0].result);
}
