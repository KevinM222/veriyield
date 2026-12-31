"use client";

import { useEffect, useState } from "react";
import {
  BETA_ACK_TEXT,
  betaDisclaimerApplies,
  readBetaAck,
  readBetaDisclaimerFlag,
  writeBetaAck,
} from "../_lib/betaDisclaimer";

function browserStorage() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function useBetaDepositAck({ address, chainId, connected }) {
  const applies = betaDisclaimerApplies({
    flag: readBetaDisclaimerFlag(),
    chainId,
    connected: Boolean(connected && address),
    surface: "dashboard",
  });
  const [ack, setAckState] = useState({ address: null, chainId: null, value: false });

  useEffect(() => {
    setAckState({ address, chainId, value: readBetaAck(address, browserStorage(), chainId) });
  }, [address, chainId]);

  const setAck = (next) => {
    const value = Boolean(next);
    writeBetaAck(address, browserStorage(), value, chainId);
    setAckState({ address, chainId, value });
  };

  // Do not reuse the previous wallet or chain acknowledgement during the render before the effect runs.
  const acknowledged = ack.address === address && ack.chainId === chainId && ack.value;

  return {
    applies,
    acknowledged,
    required: applies && Boolean(address),
    blocked: applies && Boolean(address) && !acknowledged,
    setAck,
  };
}

export function BetaDepositAck({ visible, checked, onChange }) {
  if (!visible) return null;
  return (
    <label
      className="mb-3 flex min-h-11 items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
      data-testid="beta-deposit-ack"
    >
      <input
        type="checkbox"
        className="mt-1 h-5 w-5 shrink-0"
        checked={Boolean(checked)}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="break-words">{BETA_ACK_TEXT}</span>
    </label>
  );
}
