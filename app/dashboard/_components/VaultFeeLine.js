"use client";

import { useEffect, useState } from "react";
import { guardrailsReadClients } from "../_lib/guardrailsRead";
import { subscribeVaultReads } from "../_lib/vaultReads";
import {
  FEE_LOADING_LINE,
  TESTNET_NO_FEE_LINE,
  feeCapableVaultForChain,
  readFeeLine,
  testnetV1Strategy,
} from "../_lib/vaultFee";

const BASE_SEPOLIA_CHAIN_ID = 84532;

/**
 * Fee line on the Testnet vault card. The v1 testnet vault has no fee, so the
 * line is "Fees: 0% (testnet)" and no read is made. Only a configured
 * fee-capable vault reads its fee live from the strategy.
 * The card always shows the Base Sepolia testnet vault, on every network.
 */
export function VaultFeeLine() {
  const feeVault = feeCapableVaultForChain(BASE_SEPOLIA_CHAIN_ID);
  const live = Boolean(feeVault) && feeVault.strategy.toLowerCase() !== String(testnetV1Strategy() || "").toLowerCase();
  const [line, setLine] = useState(live ? FEE_LOADING_LINE : TESTNET_NO_FEE_LINE);

  useEffect(() => {
    if (!live) {
      setLine(TESTNET_NO_FEE_LINE);
      return undefined;
    }
    let cancelled = false;
    const load = async () => {
      let next = null;
      for (const client of guardrailsReadClients()) {
        next = await readFeeLine(client, feeVault);
        if (!next.endsWith("Unavailable") && !next.includes("accrued Unavailable")) break;
      }
      if (!cancelled && next) setLine(next);
    };
    void load();
    const timer = setInterval(() => { void load(); }, 30_000);
    const stop = subscribeVaultReads(() => { void load(); });
    return () => {
      cancelled = true;
      clearInterval(timer);
      stop();
    };
    // feeVault is a fresh object each render; its addresses are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, feeVault?.strategy, feeVault?.safe]);

  return <p className="text-xs text-gray-300 mb-2 break-words" data-testid="vault-fee-line">{line}</p>;
}
