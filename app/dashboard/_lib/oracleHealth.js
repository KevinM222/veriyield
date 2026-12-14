import { SEQUENCER_FEEDS } from "./chainlinkFeeds";
import { formatFeedAge } from "./vaultLiveFacts";
import { BASE_SEPOLIA_CHAIN_ID } from "./vaultDeployments";

/** Base Sepolia has no Chainlink L2 sequencer feed. The vault hook bypasses that check. */
export const BASE_SEPOLIA_SEQUENCER_COPY = "Sequencer check bypassed on Base Sepolia. No Chainlink L2 sequencer feed applies here.";

function freshnessLabel(quote) {
  if (!quote || quote.status === "loading") return { text: "USDC/USD …", status: "loading" };
  if (quote.status === "none") return { text: "USDC/USD not available on this network", status: "none" };
  if (quote.status === "stale") {
    return { text: "USDC/USD stale", status: "stale" };
  }
  if (quote.status !== "live") return { text: "USDC/USD unavailable", status: "unavailable" };
  const age = quote.updatedAt != null ? Math.max(0, Math.floor(Date.now() / 1000) - Number(quote.updatedAt)) : null;
  if (age == null || !Number.isFinite(age)) return { text: "USDC/USD live", status: "live" };
  const pretty = formatFeedAge(age);
  if (!pretty) return { text: "USDC/USD live", status: "live" };
  return { text: `USDC/USD live (${pretty} ago)`, status: "live" };
}

export function sequencerHealth(chainId, chainlink) {
  if (Number(chainId) === BASE_SEPOLIA_CHAIN_ID) {
    return { text: BASE_SEPOLIA_SEQUENCER_COPY, status: "bypassed" };
  }
  const hasFeed = chainId != null && Boolean(SEQUENCER_FEEDS[chainId]);
  if (!hasFeed) {
    return { text: "No L2 sequencer feed on this network", status: "none" };
  }
  if (!chainlink || chainlink.status === "loading" || chainlink.reason === "loading") {
    return { text: "Sequencer …", status: "loading" };
  }
  if (chainlink.sequencerOk) {
    return { text: "Sequencer up", status: "live" };
  }
  return { text: "Sequencer down or in grace period", status: "unavailable" };
}

export function oracleHealth(chainId, chainlink, peg) {
  return {
    peg: peg || { text: "USDC/USD …", live: false, status: "loading" },
    sequencer: sequencerHealth(chainId, chainlink),
    freshness: freshnessLabel(chainlink?.usdcUsd),
  };
}

/**
 * Peg and freshness are the same sentence while the feed is loading, stale,
 * missing, or unavailable. The card shows that sentence once.
 */
export function oracleStatusLines(health) {
  const peg = health?.peg || { text: "", status: "loading" };
  const sequencer = health?.sequencer || { text: "", status: "none" };
  const freshness = health?.freshness || { text: "", status: "loading" };
  const lines = [
    { id: "peg", text: peg.text, muted: peg.status !== "live" },
    {
      id: "sequencer",
      text: sequencer.text,
      muted: sequencer.status !== "live" && sequencer.status !== "none" && sequencer.status !== "bypassed",
    },
  ];
  if (freshness.text && freshness.text !== peg.text) {
    lines.push({
      id: "freshness",
      text: freshness.text,
      muted: freshness.status !== "live",
    });
  }
  return lines;
}
