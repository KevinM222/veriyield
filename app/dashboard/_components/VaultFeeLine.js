"use client";

import { useEffect, useState } from "react";
import { guardrailsReadClients } from "../_lib/guardrailsRead";
import { subscribeVaultReads } from "../_lib/vaultReads";
import {
  FEE_LOADING_LINE,
  TESTNET_NO_FEE_LINE,
  feeLinePlan,
  readFeeLineWithFallback,
} from "../_lib/vaultFee";

/**
 * Fee line on the vault card.
 * - The known v1 testnet vault (0x1c324c6e…, strategy 0x901a7b86…) has no fee:
 *   "Fees: 0% (testnet)", with no read.
 * - A vault registered in FEE_CAPABLE_VAULTS reads its fee live from its strategy.
 * - Any other vault, or no deployed vault, shows no fee line.
 * The card always shows the Base Sepolia testnet vault, on every network.
 * No mainnet fee card exists yet; the mainnet entry stays unused until one does.
 */
export function VaultFeeLine() {
  const plan = feeLinePlan();
  const kind = plan.kind;
  const [line, setLine] = useState(kind === "live" ? FEE_LOADING_LINE : TESTNET_NO_FEE_LINE);

  useEffect(() => {
    if (kind !== "live") return undefined;
    let cancelled = false;
    let latest = 0;
    const load = async () => {
      // Only the newest refresh may update the line, so an older, slower
      // result cannot overwrite a newer one.
      const ticket = ++latest;
      const next = await readFeeLineWithFallback(guardrailsReadClients(), plan);
      if (!cancelled && ticket === latest) setLine(next);
    };
    void load();
    const timer = setInterval(() => { void load(); }, 30_000);
    const stop = subscribeVaultReads(() => { void load(); });
    return () => {
      cancelled = true;
      clearInterval(timer);
      stop();
    };
    // plan is a fresh object each render; its fields are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, plan.strategy, plan.safe]);

  if (kind === "none") return null;
  return <p className="text-xs text-gray-300 mb-2 break-words" data-testid="vault-fee-line">{kind === "testnet" ? TESTNET_NO_FEE_LINE : line}</p>;
}
