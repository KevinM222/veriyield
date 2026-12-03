import { describe, expect, it } from "vitest";
import { configSchema } from "./config";
import { chainCalls, pairSlug } from "./monitor";
import manifest from "../../contracts/deployments/base-sepolia.json";
import sepoliaJson from "./config.sepolia.json";
import simulationJson from "./config.simulation.json";

const files: Record<string, unknown> = { "config.simulation.json": simulationJson, "config.sepolia.json": sepoliaJson };
// Deep copy so tests can mutate freely.
const load = (p: string) => JSON.parse(JSON.stringify(files[p]));

// CRE chain selector names enabled for the VeriYield tenant (`cre workflow supported-chains`, 2 Dec 2026).
const SUPPORTED = new Set([
  "ethereum-mainnet",
  "ethereum-mainnet-base-1",
  "ethereum-mainnet-arbitrum-1",
  "ethereum-mainnet-optimism-1",
  "polygon-mainnet",
  "avalanche-mainnet",
  "ethereum-testnet-sepolia-base-1",
]);

describe("config.simulation.json (mainnet monitor)", () => {
  const parsed = configSchema.parse(load("config.simulation.json"));
  const m = parsed.monitor!;

  it("parses and covers the six app chains", () => {
    expect(parsed.sepolia).toBeUndefined();
    expect(m.chains.map((c) => c.chainId).sort((a, b) => a - b)).toEqual([1, 10, 137, 8453, 42161, 43114]);
    expect(m.chains.find((c) => c.id === m.primaryChain)).toBeDefined();
  });

  it("uses only simulator-supported chains and stays inside the 15-read CRE limit (one read per chain)", () => {
    for (const c of m.chains) expect(SUPPORTED.has(c.chainName)).toBe(true);
    expect(m.chains.length).toBeLessThanOrEqual(15);
  });

  it("has a USDC/USD feed on every chain, a source for every address, and sane bands", () => {
    for (const c of m.chains) {
      expect(c.feeds.some((f) => f.pair === "USDC/USD" && f.kind === "stablecoin")).toBe(true);
      for (const f of c.feeds) {
        expect(f.source).toMatch(/^https:\/\/docs\.chain\.link\//);
        expect(f.minPrice).toBeLessThan(f.maxPrice);
        if (f.kind === "stablecoin") expect(f.minPrice <= 1 && f.maxPrice >= 1).toBe(true);
      }
      if (c.aave) expect(c.aave.source).toMatch(/^https:\/\/github\.com\/bgd-labs\/aave-address-book\//);
      const names = c.feeds.map((f) => pairSlug(f.pair));
      expect(new Set(names).size).toBe(names.length);
      // aggregate3 batches every read for the chain into one call.
      expect(chainCalls(c).length).toBe(c.feeds.length * 2 + (c.sequencerUptimeFeed ? 1 : 0) + (c.aave ? 1 : 0));
    }
  });

  it("cross-checks USDC/USD (warn 50 / critical 200 bps) and ETH/USD (warn 200 bps) across chains that carry the pair", () => {
    expect(m.crossChecks).toEqual([
      { pair: "USDC/USD", warnSpreadBps: 50, criticalSpreadBps: 200 },
      { pair: "ETH/USD", warnSpreadBps: 200 },
    ]);
    for (const cc of m.crossChecks!) expect(m.chains.filter((c) => c.feeds.some((f) => f.pair === cc.pair)).length).toBeGreaterThanOrEqual(2);
  });

  it("has sequencer feeds on exactly Base, Arbitrum and OP Mainnet", () => {
    const withSeq = m.chains.filter((c) => c.sequencerUptimeFeed).map((c) => c.id).sort();
    expect(withSeq).toEqual(["arbitrum", "base", "optimism"]);
    expect(m.sequencerGracePeriodSeconds).toBe(3600);
  });
});

describe("config.sepolia.json", () => {
  const parsed = configSchema.parse(load("config.sepolia.json"));
  const s = parsed.sepolia!;
  const eq = (a: string | undefined, b: string) => expect(a?.toLowerCase()).toBe(b.toLowerCase());

  it("parses as the sepolia profile on a supported chain", () => {
    expect(parsed.monitor).toBeUndefined();
    expect(SUPPORTED.has(s.chainName)).toBe(true);
  });

  it("batches through canonical Multicall3 with tight backing tolerances", () => {
    expect(s.multicall3).toBe("0xcA11bde05977b3631167028862bE2a173976CA11");
    expect(s.backing).toEqual({ shortfallToleranceBps: 1, maxUnreportedGainBps: 100 });
    // Backing checks need both of these; without them the three checks are skipped.
    expect(s.vault.strategy).toBeDefined();
    expect(s.vault.aUsdc).toBeDefined();
  });

  it("matches the committed live manifest (contracts/deployments/base-sepolia.json)", () => {
    expect(manifest.chainId).toBe(84532);
    eq(s.vault.vault, manifest.vault);
    eq(s.vault.expectedAsset, manifest.usdc);
    eq(s.vault.strategy, manifest.strategy);
    eq(s.vault.hook, manifest.hook);
    eq(s.vault.aUsdc, manifest.aUsdc);
    eq(s.usdcUsdFeed, manifest.usdcUsdFeed);
  });

  it("governance addresses match the manifest and the allocator limits are pinned", () => {
    const g = s.governance!;
    eq(g.guardian, manifest.guardian);
    eq(g.guardianModule, manifest.guardianModule);
    eq(g.allocator, manifest.allocator);
    eq(g.allocatorGuard, manifest.allocatorGuard);
    eq(g.reporter, manifest.reporter);
    eq(g.roleManager, manifest.roleManager);
    eq(g.timelock48, manifest.timelock48);
    eq(g.timelock72, manifest.timelock72);
    expect(g.allocatorExpected).toEqual({ capAbs: 40_000_000_000, capBps: 8000, epochMoveBps: 2500, cooldown: 3600, minIdleBps: 2000 });
    expect(g.maxReportAgeSeconds).toBe(172_800);
  });
});

describe("configSchema", () => {
  it("rejects a config with both or neither profile, and bad addresses", () => {
    const sim = load("config.simulation.json");
    const sep = load("config.sepolia.json");
    expect(configSchema.safeParse({ cronSchedule: "0 * * * * *" }).success).toBe(false);
    expect(configSchema.safeParse({ ...sim, sepolia: sep.sepolia }).success).toBe(false);
    const bad = structuredClone(sim);
    bad.monitor.chains[0].feeds[0].address = "0x1234";
    expect(configSchema.safeParse(bad).success).toBe(false);
    const badCross = structuredClone(sim);
    badCross.monitor.crossChecks = [{ pair: "USDC/USD", warnSpreadBps: 100, criticalSpreadBps: 50 }];
    expect(configSchema.safeParse(badCross).success).toBe(false);
  });
});
