import { readFileSync as nodeRead } from "node:fs";
import { describe, expect, it } from "vitest";
import { writerConfigSchema } from "./config";

const readFileSync = nodeRead as unknown as (path: string, enc: string) => string;
const catalog = JSON.parse(readFileSync(new URL("../chains.json", import.meta.url).pathname, "utf8"));

describe("per-chain writer configs", () => {
  it("parses every generated chain config and keeps Base Sepolia gas at 950000", () => {
    const sepolia = writerConfigSchema.parse(JSON.parse(readFileSync(new URL("./config.sepolia.json", import.meta.url).pathname, "utf8")));
    expect(sepolia.gasLimit).toBe("950000");
    expect(sepolia.chainSelectorName).toBe("ethereum-testnet-sepolia-base-1");
    for (const row of catalog.chains) {
      const cfg = writerConfigSchema.parse(JSON.parse(readFileSync(new URL(`./config.${row.name}.json`, import.meta.url).pathname, "utf8")));
      expect(cfg.chainSelectorName).toBe(row.chainSelectorName);
      expect(cfg.gasLimit).toBe(row.gasLimit);
      expect(Number(cfg.gasLimit)).toBeLessThanOrEqual(10_000_000);
      expect(cfg.rebalancer.chainSelector).toBe(row.ccipChainSelector);
      if (row.mainnet || row.forkOnly || row.name === "ethereum-sepolia" || row.name === "avalanche-fuji") {
        expect(cfg.rebalancerEnabled).toBe(false);
      }
    }
  });

  it("keeps Ethereum Sepolia allocation off and Fuji trading off", () => {
    const eth = writerConfigSchema.parse(JSON.parse(readFileSync(new URL("./config.ethereum-sepolia.json", import.meta.url).pathname, "utf8")));
    const fuji = writerConfigSchema.parse(JSON.parse(readFileSync(new URL("./config.avalanche-fuji.json", import.meta.url).pathname, "utf8")));
    expect(eth.rebalancerEnabled).toBe(false);
    expect(Number(eth.gasLimit)).toBeGreaterThan(950000);
    expect(fuji.tradingEnabled).toBe(false);
    expect(fuji.rebalancerEnabled).toBe(false);
  });
});
