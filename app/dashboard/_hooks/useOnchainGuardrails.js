"use client";

import { useEffect, useState } from "react";
import { subscribeVaultReads } from "../_lib/vaultReads";
import { GUARDRAILS_UNAVAILABLE, readOnchainGuardrails } from "../_lib/guardrailsRead";
import { readTestnetVaultDeployment } from "../_lib/vaultDeployments";

const LOADING = { status: "loading", rows: [] };
const OFF = { status: "off", rows: [] };

/**
 * Guardrails for the live Base Sepolia testnet vault, read on every network
 * and while disconnected. The selected network does not change this read.
 */
export function useOnchainGuardrails() {
  const gate = readTestnetVaultDeployment();
  const enabled = Boolean(gate.enabled);
  const [view, setView] = useState(enabled ? LOADING : OFF);

  useEffect(() => {
    if (!enabled) {
      setView(OFF);
      return undefined;
    }
    let cancelled = false;
    let latest = 0;
    const load = async () => {
      const ticket = ++latest;
      let next;
      try {
        next = await readOnchainGuardrails();
      } catch {
        next = GUARDRAILS_UNAVAILABLE;
      }
      // A thrown or malformed read renders as Unavailable, never as a blank card.
      if (!next || !Array.isArray(next.rows)) next = GUARDRAILS_UNAVAILABLE;
      if (!cancelled && ticket === latest) setView(next);
    };
    void load();
    const timer = setInterval(() => { void load(); }, 30_000);
    const stop = subscribeVaultReads(() => { void load(); });
    return () => {
      cancelled = true;
      clearInterval(timer);
      stop();
    };
  }, [enabled]);

  return view;
}
