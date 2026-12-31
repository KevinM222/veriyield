"use client";

import { useAccount, useChainId } from "wagmi";
import {
  BETA_BANNER_TEXT,
  betaDisclaimerApplies,
  readBetaDisclaimerFlag,
} from "../_lib/betaDisclaimer";

export function BetaDisclaimerBannerView({ visible }) {
  if (!visible) return null;
  return (
    <p
      role="status"
      data-testid="beta-disclaimer-banner"
      className="mb-6 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100 break-words"
    >
      {BETA_BANNER_TEXT}
    </p>
  );
}

export function BetaDisclaimerBanner() {
  const { isConnected, chainId: walletChainId } = useAccount();
  const configChainId = useChainId();
  const chainId = isConnected ? walletChainId : configChainId;
  const visible = betaDisclaimerApplies({
    flag: readBetaDisclaimerFlag(),
    chainId,
    connected: Boolean(isConnected),
    surface: "dashboard",
  });
  return <BetaDisclaimerBannerView visible={visible} />;
}
