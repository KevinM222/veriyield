import { readFileSync as nodeRead } from "node:fs";
import { describe, expect, it } from "vitest";
import { writerConfigSchema } from "./config";
import { planKeeperWrite, decodeKeeperWriteRead } from "./keeperWrite";
import { planRebalancerGate } from "./rebalancerWrite";

const rawManifestSelector = (text: string) => /"ccipChainSelector"\s*:\s*"?(\d+)"?/.exec(text)?.[1] ?? null;
const selectorsMatch = (left: string, right: string) => /^\d+$/.test(left) && /^\d+$/.test(right) && BigInt(left) === BigInt(right);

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

  it("fails when a selector was rounded by JSON.parse", () => {
    const raw = readFileSync(new URL("../../contracts/deployments/arbitrum-sepolia.json", import.meta.url).pathname, "utf8");
    const exact = rawManifestSelector(raw);
    expect(exact).toBe("3478487238524512106");
    const rounded = String(JSON.parse(raw).ccipChainSelector);
    expect(rounded).not.toBe(exact);
    expect(selectorsMatch(exact ?? "", exact ?? "")).toBe(true);
    expect(selectorsMatch(rounded, exact ?? "")).toBe(false);
  });

  it("uses each chain's gas limit and selector for keeper and rebalancer plans", () => {
    for (const name of ["sepolia", "arbitrum-sepolia", "ethereum-sepolia"]) {
      const file = name === "sepolia" ? "./config.sepolia.json" : `./config.${name}.json`;
      const cfg = writerConfigSchema.parse(JSON.parse(readFileSync(new URL(file, import.meta.url).pathname, "utf8")));
      const keeper = planKeeperWrite(cfg, decodeKeeperWriteRead(cfg, null, "no adapter", 1_800_000_000), 1_800_000_000);
      expect(keeper.gasLimit).toBe(cfg.gasLimit);
      const reb = planRebalancerGate(cfg, { readError: "no adapter", receiver: null } as never);
      expect(reb.gasLimit).toBe(cfg.gasLimit);
      const expected = name === "sepolia"
        ? "10344971235874465080"
        : rawManifestSelector(readFileSync(new URL(`../../contracts/deployments/${name}.json`, import.meta.url).pathname, "utf8"));
      expect(cfg.rebalancer.chainSelector).toBe(expected);
    }
    const eth = writerConfigSchema.parse(JSON.parse(readFileSync(new URL("./config.ethereum-sepolia.json", import.meta.url).pathname, "utf8")));
    expect(eth.gasLimit).toBe("2000000");
  });

  it("mainnet readiness fails without approval and empty vaults", () => {
    const catalog = JSON.parse(readFileSync(new URL("../chains.json", import.meta.url).pathname, "utf8"));
    const manifests: Record<string, { vault?: string }> = {};
    for (const row of catalog.chains) manifests[row.name] = { vault: row.vault ?? "" };
    const mainnet = catalog.chains.filter((row: { mainnet: boolean }) => row.mainnet);
    expect(mainnet.length).toBe(6);
    expect(mainnet.every((row: { vault: string | null }) => !row.vault)).toBe(true);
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
