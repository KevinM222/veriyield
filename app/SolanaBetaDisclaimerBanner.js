"use client";

import { usePathname } from "next/navigation";
import {
  BETA_BANNER_TEXT,
  betaDisclaimerApplies,
  readBetaDisclaimerFlag,
} from "./dashboard/_lib/betaDisclaimer";

/** Banner for /solana only. Does not edit app/solana. Solana mainnet is in scope. */
export function SolanaBetaDisclaimerBanner() {
  const pathname = usePathname();
  if (pathname !== "/solana") return null;
  const visible = betaDisclaimerApplies({
    flag: readBetaDisclaimerFlag(),
    surface: "solana",
    connected: false,
  });
  if (!visible) return null;
  return (
    <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6">
      <p
        role="status"
        data-testid="beta-disclaimer-banner"
        className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100 break-words"
      >
        {BETA_BANNER_TEXT}
      </p>
    </div>
  );
}
