import { SEQUENCER_FEEDS } from "./chainlinkFeeds";

function freshnessLabel(quote) {
  if (!quote || quote.status === "loading") return { text: "USDC/USD …", status: "loading" };
  if (quote.status === "none") return { text: "USDC/USD not available on this network", status: "none" };
  if (quote.status === "stale") {
    return { text: "USDC/USD stale", status: "stale" };
  }
  if (quote.status !== "live") return { text: "USDC/USD unavailable", status: "unavailable" };
  const age = quote.updatedAt != null ? Math.max(0, Math.floor(Date.now() / 1000) - Number(quote.updatedAt)) : null;
  if (age == null || !Number.isFinite(age)) return { text: "USDC/USD live", status: "live" };
  const pretty = age < 60 ? `${age}s` : age < 3600 ? `${Math.round(age / 60)}m` : `${(age / 3600).toFixed(1)}h`;
  return { text: `USDC/USD live (${pretty} ago)`, status: "live" };
}

export function sequencerHealth(chainId, chainlink) {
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
