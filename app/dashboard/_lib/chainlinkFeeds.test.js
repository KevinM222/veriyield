import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import { STALENESS_MARGIN_SECONDS } from "./validateRound";
import { readFileSync } from "node:fs";
import {
  ethUsdStaleAfterMs,
  getPriceFeed,
  hasAnyPriceFeed,
  sequencerAddress,
} from "./chainlinkFeeds";
import { BASE_SEPOLIA_SEQUENCER_COPY, oracleHealth } from "./oracleHealth";
import { usdcPegStatus } from "../_hooks/useChainlinkPrices";

describe("Base Sepolia USDC/USD feed", () => {
  it("uses the manifest feed, a 24h heartbeat, and no Chainlink sequencer feed", () => {
    const feed = getPriceFeed(84532, "USDC/USD");
    expect(feed).not.toBeNull();
    expect(feed.address).toBe(getAddress(baseSepoliaManifest.usdcUsdFeed));
    expect(baseSepoliaManifest.usdcUsdFeed.toLowerCase()).toBe("0xd30e2101a97dcbaebcbc04f14c3f624e67a35165");
    expect(feed.heartbeat).toBe(86_400);
    expect(feed.heartbeat + STALENESS_MARGIN_SECONDS).toBe(90_000);
    expect(hasAnyPriceFeed(84532)).toBe(true);
    expect(sequencerAddress(84532)).toBeNull();
  });

  it("lets the oracle card quote USDC/USD once the feed is present", () => {
    const peg = usdcPegStatus({ status: "live", price: 0.99963457, pair: "USDC/USD" });
    const health = oracleHealth(84532, {
      status: "ready",
      usdcUsd: { status: "live", updatedAt: 1_796_299_055, pair: "USDC/USD" },
      sequencerOk: true,
    }, peg);
    expect(health.peg.text).toMatch(/USDC\/USD/);
    expect(health.peg.text).not.toMatch(/not available/);
    expect(health.freshness.status).toBe("live");
    expect(health.sequencer.text).toBe(BASE_SEPOLIA_SEQUENCER_COPY);
    expect(health.sequencer.status).toBe("bypassed");
    expect(health.sequencer.text).not.toMatch(/No L2 sequencer feed/);
    const mainnet = oracleHealth(1, {
      status: "ready",
      usdcUsd: { status: "live", updatedAt: 1_796_299_055, pair: "USDC/USD" },
      sequencerOk: true,
    }, peg);
    expect(mainnet.sequencer.text).toBe("No L2 sequencer feed on this network");
  });

  it("stales the ETH/USD line on the same heartbeat-plus-hour limit as portfolio prices", () => {
    expect(ethUsdStaleAfterMs(1)).toBe((3600 + STALENESS_MARGIN_SECONDS) * 1000);
    expect(ethUsdStaleAfterMs(8453)).toBe((1200 + STALENESS_MARGIN_SECONDS) * 1000);
    expect(ethUsdStaleAfterMs(999)).toBeNull();
    const hook = readFileSync(new URL("./useChainlinkEthUsd.js", import.meta.url), "utf8");
    expect(hook).toContain("ethUsdStaleAfterMs(chainId)");
  });
});
