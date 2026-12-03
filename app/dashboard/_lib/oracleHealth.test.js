import { describe, expect, it } from "vitest";
import { usdcPegStatus } from "../_hooks/useChainlinkPrices";
import { oracleHealth, oracleStatusLines } from "./oracleHealth";

describe("oracle status lines", () => {
  it("shows one USDC/USD sentence when peg and freshness say the same thing", () => {
    for (const usdcUsd of [
      { status: "loading" },
      { status: "stale" },
      { status: "unavailable" },
      { status: "none" },
    ]) {
      const peg = usdcPegStatus(usdcUsd);
      const health = oracleHealth(84532, { status: "ready", usdcUsd, sequencerOk: true }, peg);
      const lines = oracleStatusLines(health);
      const usdcLines = lines.filter((line) => String(line.text).startsWith("USDC/USD"));
      expect(usdcLines).toHaveLength(1);
      expect(lines.some((line) => line.id === "sequencer")).toBe(true);
    }
  });

  it("keeps a live price and its age on separate lines", () => {
    const peg = usdcPegStatus({ status: "live", price: 1, pair: "USDC/USD" });
    const health = oracleHealth(84532, {
      status: "ready",
      usdcUsd: { status: "live", updatedAt: Math.floor(Date.now() / 1000), pair: "USDC/USD" },
      sequencerOk: true,
    }, peg);
    const lines = oracleStatusLines(health);
    expect(lines.filter((line) => line.id === "peg")).toHaveLength(1);
    expect(lines.filter((line) => line.id === "freshness")).toHaveLength(1);
    expect(lines.find((line) => line.id === "freshness").text).toMatch(/USDC\/USD live/);
  });
});
