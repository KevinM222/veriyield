import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeFunctionData, encodeFunctionResult, type Hex } from "viem";
import { aggregate3Reply, FIXTURE_NOW as NOW, LIVE, liveResults, sepoliaCfg as cfg } from "./fixtures.sepolia";
import { decodeAggregate3, encodeAggregate3, type CallResult } from "./multicall";
import { decodeSepolia, erc20Abi, SEPOLIA_READS, sepoliaCalls, sepoliaInputs, strategyAbi, vaultAbi } from "./sepolia";
import { buildVaultReport, checkBacking, checkStrategyWiring } from "./vaultReport";

const V = cfg.vault;

const backingIn = (o: Partial<Parameters<typeof checkBacking>[0]> = {}) => ({
  totalAssets: LIVE.totalAssets,
  vaultCash: LIVE.cash,
  strategyAssets: LIVE.stratAssets,
  aTokenBalance: LIVE.aBal,
  totalDebt: LIVE.debt,
  shortfallToleranceBps: 1,
  maxUnreportedGainBps: 100,
  ...o,
});

describe("checkStrategyWiring", () => {
  const good = { vault: V.vault, vaultStrategy: V.strategy!.toUpperCase().replace("0X", "0x"), expectedStrategy: V.strategy!, strategyVault: V.vault, strategyAToken: V.aUsdc, expectedAToken: V.aUsdc! };
  it("passes when vault, strategy and aToken point at each other (case-insensitive)", () => {
    expect(checkStrategyWiring(good)).toEqual({ status: "pass", problems: [] });
  });
  it("names every mismatch, including unreadable values", () => {
    const r = checkStrategyWiring({ ...good, vaultStrategy: "0x0000000000000000000000000000000000000001", strategyVault: null, strategyAToken: undefined });
    expect(r.status).toBe("fail");
    expect(r.problems).toHaveLength(3);
    expect(r.problems[1]).toContain("strategy.vault() is unreadable");
  });
});

describe("checkBacking", () => {
  it("passes the live state: +3 units of unreported Aave interest (0.003 bps)", () => {
    const r = checkBacking(backingIn());
    expect(r.backing).toBe("10000003");
    expect(r.gapBps).toBe(0.003);
    expect(r.accrued).toBe("3");
    expect(r.shortfall.status).toBe("pass");
    expect(r.unreported.status).toBe("pass");
  });
  it("fails a shortfall beyond tolerance (e.g. strategy lost funds)", () => {
    const r = checkBacking(backingIn({ strategyAssets: 3_000_000n }));
    expect(r.gapBps).toBe(-999.999);
    expect(r.shortfall.status).toBe("fail");
    // 1 unit short on 10 USDC is 0.001 bps: inside a 1 bps tolerance.
    expect(checkBacking(backingIn({ vaultCash: 6_000_000n, strategyAssets: 3_999_999n })).shortfall.status).toBe("pass");
  });
  it("flags unreported gain above the limit (share price lagging Aave accrual)", () => {
    const r = checkBacking(backingIn({ strategyAssets: 4_200_000n, aTokenBalance: 4_200_000n }));
    expect(r.gapBps).toBe(200.001);
    expect(r.unreported.status).toBe("fail");
    expect(r.shortfall.status).toBe("pass");
    expect(r.accrued).toBe("200001");
  });
  it("passes an empty vault and fails closed on unreadable or negative inputs", () => {
    expect(checkBacking(backingIn({ totalAssets: 0n, vaultCash: 0n, strategyAssets: 0n })).shortfall.status).toBe("pass");
    for (const bad of [{ totalAssets: null }, { vaultCash: undefined }, { strategyAssets: "x" }, { vaultCash: -1n }]) {
      const r = checkBacking(backingIn(bad as never));
      expect(r.readable).toBe(false);
      expect(r.shortfall.status).toBe("fail");
      expect(r.unreported.status).toBe("fail");
    }
  });
  it("still checks backing when the aToken balance is unreadable (accrued = n/a)", () => {
    const r = checkBacking(backingIn({ aTokenBalance: null }));
    expect(r.accrued).toBeNull();
    expect(r.shortfall.status).toBe("pass");
  });
});

const ok = (returnData: Hex): CallResult => ({ success: true, returnData });
const results = liveResults;
const report = (d: ReturnType<typeof decodeSepolia>) => buildVaultReport(sepoliaInputs(cfg, d, NOW));
const check = (r: ReturnType<typeof report>, n: string) => r.checks.find((c) => c.name === n)!;

describe("sepoliaCalls", () => {
  it("batches all 14 reads into one aggregate3 call with the right targets and args", () => {
    const calls = sepoliaCalls(cfg);
    expect(calls).toHaveLength(14);
    expect(encodeAggregate3(calls).startsWith("0x82ad56cb")).toBe(true);
    const at = (k: (typeof SEPOLIA_READS)[number]) => calls[SEPOLIA_READS.indexOf(k)]!;
    expect(at("feedRound").target.toLowerCase()).toBe(cfg.usdcUsdFeed.toLowerCase());
    expect(at("strategyAssets").target.toLowerCase()).toBe(V.strategy!.toLowerCase());
    expect(at("vaultCash").target.toLowerCase()).toBe(V.expectedAsset.toLowerCase());
    expect(decodeFunctionData({ abi: erc20Abi, data: at("vaultCash").callData }).args[0].toLowerCase()).toBe(V.vault.toLowerCase());
    expect(at("aTokenBalance").target.toLowerCase()).toBe(V.aUsdc!.toLowerCase());
    expect(decodeFunctionData({ abi: erc20Abi, data: at("aTokenBalance").callData }).args[0].toLowerCase()).toBe(V.strategy!.toLowerCase());
    expect(at("totalIdle").callData).toBe(encodeFunctionData({ abi: vaultAbi, functionName: "totalIdle" }));
  });
});

describe("Sepolia report from multicall results", () => {
  it("passes all 9 checks on the live state (round-tripped through aggregate3 encoding)", () => {
    const data = aggregate3Reply(results());
    const r = report(decodeSepolia(decodeAggregate3(data, 14)));
    expect(r.checks.map((c) => c.name)).toEqual([
      "sepolia-usdc-feed-positive",
      "sepolia-usdc-feed-freshness",
      "sepolia-usdc-peg",
      "vault-asset",
      "vault-totals-share-price",
      "vault-not-shutdown",
      "vault-strategy-wiring",
      "vault-backing",
      "vault-unreported-yield",
    ]);
    expect(r.ok).toBe(true);
    expect(r.summary).toBe("PASS: 9/9 checks passed");
    expect(r.backing?.backing).toBe("10000003");
  });
  it("a reverted strategy read fails only the checks that use it", () => {
    const r = report(decodeSepolia(results({ strategyAssets: { success: false, returnData: "0x" } })));
    expect(check(r, "vault-backing").status).toBe("fail");
    expect(check(r, "vault-backing").detail).toContain("strategyAssets: totalAssets() reverted");
    expect(check(r, "vault-strategy-wiring").status).toBe("pass");
    expect(check(r, "vault-totals-share-price").status).toBe("pass");
    expect(r.severity).toBe("critical");
  });
  it("a strategy pointing at the wrong vault fails wiring (critical)", () => {
    const wrong = ok(encodeFunctionResult({ abi: strategyAbi, functionName: "vault", result: "0x0000000000000000000000000000000000000bad" }));
    const r = report(decodeSepolia(results({ strategyVault: wrong })));
    expect(check(r, "vault-strategy-wiring").status).toBe("fail");
    expect(r.failedChecks).toEqual(["vault-strategy-wiring"]);
  });
  it("empty return data (no contract) is explained", () => {
    const r = report(decodeSepolia(results({ strategy: { success: true, returnData: "0x" } })));
    expect(check(r, "vault-strategy-wiring").detail).toContain("no contract at address");
  });
  it("a failed multicall fails every check with the reason and does not throw", () => {
    const r = report(decodeSepolia(null, "rpc timeout"));
    expect(r.ok).toBe(false);
    expect(r.checks.filter((c) => c.status === "pass").map((c) => c.name)).toEqual([]);
    expect(check(r, "sepolia-usdc-feed-positive").detail).toContain("multicall failed: rpc timeout");
    expect(check(r, "vault-backing").detail).toContain("rpc timeout");
  });
  it("skips the backing checks when the config has no strategy/aUSDC", () => {
    const noStrat = { ...cfg, vault: { ...cfg.vault, strategy: undefined, aUsdc: undefined } };
    const r = buildVaultReport(sepoliaInputs(noStrat, decodeSepolia(results()), NOW));
    expect(r.checks).toHaveLength(6);
    expect(r.backing).toBeUndefined();
  });
});

describe("sepolia feed early-warning inputs come from config", () => {
  it("maxAge = heartbeat + margin; grace and headroom from config, defaults 300 and 900 when absent", () => {
    const d = decodeSepolia(results());
    const a = sepoliaInputs(cfg, d, NOW).feed;
    expect(a.maxAgeSeconds).toBe(cfg.feedHeartbeatSeconds + cfg.stalenessMarginSeconds);
    expect(a.heartbeatSeconds).toBe(cfg.feedHeartbeatSeconds);
    const custom = sepoliaInputs({ ...cfg, feedLateGraceSeconds: 60, feedCriticalHeadroomSeconds: 1800, feedHeartbeatSeconds: 1000, stalenessMarginSeconds: 500 }, d, NOW).feed;
    expect(custom).toMatchObject({ maxAgeSeconds: 1500, heartbeatSeconds: 1000, lateGraceSeconds: 60, criticalHeadroomSeconds: 1800 });
    const { feedLateGraceSeconds: _g, feedCriticalHeadroomSeconds: _h, ...bare } = cfg;
    expect(sepoliaInputs(bare, d, NOW).feed).toMatchObject({ lateGraceSeconds: 300, criticalHeadroomSeconds: 900 });
  });
});
