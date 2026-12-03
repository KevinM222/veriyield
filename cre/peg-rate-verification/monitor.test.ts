import { describe, expect, it } from "vitest";
import { encodeFunctionResult, type Hex } from "viem";
import type { ChainConfig, MonitorConfig } from "./config";
import {
  aaveCheck,
  buildMonitorReport,
  chainCalls,
  chainChecks,
  decodeChain,
  feedFreshnessCheck,
  feedPriceCheck,
  pairSlug,
  sequencerCheck,
  type ChainReadings,
} from "./monitor";
import {
  aaveDataProviderAbi,
  aggregatorV3Abi,
  decodeAave,
  decodeAggregate3,
  decodeFeed,
  decodeSequencer,
  encodeAggregate3,
  failure,
  multicall3Abi,
  type CallResult,
  type FeedReading,
} from "./multicall";
import { RAY } from "./report";

const NOW = 1_700_000_000;
const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;

const roundData = (answer: bigint, startedAt: bigint, updatedAt: bigint): Hex =>
  encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "latestRoundData", result: [1n, answer, startedAt, updatedAt, 1n] });
const decimalsData = (d: number): Hex => encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", result: d });
const reserveData = (liquidityRate: bigint): Hex =>
  encodeFunctionResult({
    abi: aaveDataProviderAbi,
    functionName: "getReserveData",
    result: [0n, 0n, 0n, 0n, 0n, liquidityRate, 0n, 0n, 0n, RAY, RAY, NOW],
  });
const ok = (returnData: Hex): CallResult => ({ success: true, returnData });
const reverted: CallResult = { success: false, returnData: "0x" };

const usdc = {
  pair: "USDC/USD",
  kind: "stablecoin" as const,
  address: A(1),
  decimals: 8,
  heartbeatSeconds: 86_400,
  minPrice: 0.98,
  maxPrice: 1.02,
  source: "test",
};
const eth = { ...usdc, pair: "ETH/USD", kind: "asset" as const, address: A(2), heartbeatSeconds: 1200, minPrice: 100, maxPrice: 100_000 };

const chain: ChainConfig = {
  id: "base",
  label: "Base",
  chainName: "ethereum-mainnet-base-1",
  chainId: 8453,
  multicall3: A(99),
  feeds: [usdc, eth],
  sequencerUptimeFeed: A(3),
  aave: { dataProvider: A(4), usdc: A(5), source: "test" },
};
const l1: ChainConfig = { id: "ethereum", label: "Ethereum", chainName: "ethereum-mainnet", chainId: 1, multicall3: A(99), feeds: [usdc] };

const cfg: MonitorConfig = {
  primaryChain: "base",
  apyMin: 0,
  apyMax: 0.25,
  stalenessMarginSeconds: 3600,
  sequencerGracePeriodSeconds: 3600,
  chains: [chain, l1],
};

const goodFeed = (answer: bigint, age = 100): Extract<FeedReading, { ok: true }> => ({
  ok: true,
  answer,
  startedAt: BigInt(NOW - age),
  updatedAt: BigInt(NOW - age),
  decimals: 8,
});
const goodBase: ChainReadings = {
  feeds: [goodFeed(99_980_000n), goodFeed(3_000_00000000n)],
  sequencer: { ok: true, answer: 0n, startedAt: BigInt(NOW - 100_000) },
  aave: { ok: true, liquidityRate: RAY / 20n },
};
const goodL1: ChainReadings = { feeds: [goodFeed(100_010_000n)] };

describe("multicall encode/decode", () => {
  it("round-trips aggregate3 results and checks the result count", () => {
    const calls = chainCalls(chain);
    // 2 feeds x (latestRoundData + decimals) + sequencer + aave
    expect(calls).toHaveLength(6);
    expect(encodeAggregate3(calls).startsWith("0x82ad56cb")).toBe(true); // aggregate3 selector
    const data = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: [
        { success: true, returnData: decimalsData(8) },
        { success: false, returnData: "0x" },
      ],
    });
    expect(decodeAggregate3(data, 2)).toEqual([
      { success: true, returnData: decimalsData(8) },
      { success: false, returnData: "0x" },
    ]);
    expect(() => decodeAggregate3(data, 3)).toThrow(/expected 3/);
    // Calling a non-contract returns "0x"; the failure detail says so in plain words.
    let err: unknown;
    try {
      decodeAggregate3("0x", 1);
    } catch (e) {
      err = e;
    }
    expect(failure(err).error).toBe("empty return data (no contract at address?)");
  });

  it("decodes a feed and fails closed on reverts, empty data, garbage, and missing results", () => {
    const r = decodeFeed(ok(roundData(99_980_000n, 10n, 20n)), ok(decimalsData(8)));
    expect(r).toEqual({ ok: true, answer: 99_980_000n, startedAt: 10n, updatedAt: 20n, decimals: 8 });
    expect(decodeFeed(reverted, ok(decimalsData(8)))).toMatchObject({ ok: false, error: "call reverted" });
    expect(decodeFeed({ success: true, returnData: "0x" }, ok(decimalsData(8)))).toMatchObject({ ok: false });
    expect(decodeFeed(ok("0x1234"), ok(decimalsData(8))).ok).toBe(false);
    expect(decodeFeed(ok(roundData(1n, 1n, 1n)), reverted)).toMatchObject({ ok: false, error: "decimals() reverted" });
    expect(decodeFeed(undefined, undefined).ok).toBe(false);
  });

  it("decodes the sequencer and Aave reads and fails closed", () => {
    expect(decodeSequencer(ok(roundData(0n, 5n, 5n)))).toEqual({ ok: true, answer: 0n, startedAt: 5n });
    expect(decodeSequencer(reverted).ok).toBe(false);
    expect(decodeAave(ok(reserveData(RAY / 20n)))).toEqual({ ok: true, liquidityRate: RAY / 20n });
    expect(decodeAave(reverted).ok).toBe(false);
    expect(decodeAave(ok("0xdeadbeef")).ok).toBe(false);
  });

  it("maps results back per chain and turns a whole-chain failure into per-read failures", () => {
    const results = [
      ok(roundData(99_980_000n, 1n, 2n)),
      ok(decimalsData(8)),
      reverted,
      ok(decimalsData(8)),
      ok(roundData(0n, 3n, 3n)),
      ok(reserveData(RAY / 20n)),
    ];
    const r = decodeChain(chain, results);
    expect(r.feeds[0]!.ok).toBe(true);
    expect(r.feeds[1]!.ok).toBe(false);
    expect(r.sequencer?.ok).toBe(true);
    expect(r.aave?.ok).toBe(true);
    const dead = decodeChain(chain, null, "rpc down");
    expect(dead.feeds.every((f) => !f.ok && f.error === "rpc down")).toBe(true);
    expect(dead.sequencer).toMatchObject({ ok: false, error: "rpc down" });
    expect(decodeChain(l1, null).sequencer).toBeUndefined();
  });
});

describe("feedPriceCheck", () => {
  it("passes an in-band stablecoin and reports bps from $1", () => {
    const c = feedPriceCheck(chain, usdc, goodFeed(99_980_000n));
    expect(c).toMatchObject({ name: "base:usdc-usd:price", status: "pass", severity: "critical" });
    expect(c.detail).toContain("-2.00 bps");
  });
  it("uses warning severity for non-stablecoins", () => {
    expect(feedPriceCheck(chain, eth, goodFeed(3_000_00000000n)).severity).toBe("warning");
  });
  it("fails a depeg, a zero or negative answer, a decimals mismatch, and a failed read", () => {
    expect(feedPriceCheck(chain, usdc, goodFeed(95_000_000n)).detail).toContain("OUT OF BAND");
    expect(feedPriceCheck(chain, usdc, goodFeed(0n)).status).toBe("fail");
    expect(feedPriceCheck(chain, usdc, goodFeed(-5n)).status).toBe("fail");
    expect(feedPriceCheck(chain, usdc, { ...goodFeed(99_980_000n), decimals: 18 }).detail).toContain("decimals() is 18");
    const failed = feedPriceCheck(chain, usdc, { ok: false, error: "call reverted" });
    expect(failed).toMatchObject({ status: "fail", detail: "Base USDC/USD read failed: call reverted" });
  });
  it("fails an implausible ETH price", () => {
    expect(feedPriceCheck(chain, eth, goodFeed(5_00000000n)).status).toBe("fail");
    expect(feedPriceCheck(chain, eth, goodFeed(500_000_00000000n)).status).toBe("fail");
  });
});

describe("feedFreshnessCheck", () => {
  it("allows heartbeat + margin and fails past it", () => {
    expect(feedFreshnessCheck(chain, eth, goodFeed(1n, 4800), NOW, 3600).status).toBe("pass");
    const stale = feedFreshnessCheck(chain, eth, goodFeed(1n, 4801), NOW, 3600);
    expect(stale.status).toBe("fail");
    expect(stale.detail).toContain("max 4800s");
  });
  it("fails a future timestamp, a zero timestamp, and a failed read", () => {
    expect(feedFreshnessCheck(chain, eth, goodFeed(1n, -600), NOW, 3600).detail).toContain("in the future");
    expect(feedFreshnessCheck(chain, eth, { ...goodFeed(1n), updatedAt: 0n }, NOW, 3600).status).toBe("fail");
    expect(feedFreshnessCheck(chain, eth, { ok: false, error: "x" }, NOW, 3600).detail).toContain("read failed");
  });
});

describe("sequencerCheck", () => {
  it("passes when up past the grace period", () => {
    expect(sequencerCheck(chain, { ok: true, answer: 0n, startedAt: BigInt(NOW - 7200) }, NOW, 3600).status).toBe("pass");
  });
  it("fails inside the grace period, when down, on an invalid answer, and on a failed read", () => {
    expect(sequencerCheck(chain, { ok: true, answer: 0n, startedAt: BigInt(NOW - 60) }, NOW, 3600).detail).toContain("grace period");
    expect(sequencerCheck(chain, { ok: true, answer: 1n, startedAt: BigInt(NOW - 9e5) }, NOW, 3600).detail).toContain("DOWN");
    expect(sequencerCheck(chain, { ok: true, answer: 2n, startedAt: BigInt(NOW - 9e5) }, NOW, 3600).detail).toContain("invalid round");
    const f = sequencerCheck(chain, { ok: false, error: "boom" }, NOW, 3600);
    expect(f).toMatchObject({ status: "fail", severity: "critical" });
  });
});

describe("aaveCheck", () => {
  it("passes a 5% rate and fails above the cap or on a failed read", () => {
    expect(aaveCheck(chain, { ok: true, liquidityRate: RAY / 20n }, 0, 0.25).detail).toContain("5.127%");
    expect(aaveCheck(chain, { ok: true, liquidityRate: RAY / 2n }, 0, 0.25).status).toBe("fail");
    expect(aaveCheck(chain, { ok: false, error: "x" }, 0, 0.25).status).toBe("fail");
  });
});

describe("buildMonitorReport", () => {
  it("passes every check with good readings and fills the legacy fields from the primary chain", () => {
    const r = buildMonitorReport(cfg, [goodBase, goodL1], NOW);
    expect(r.summary).toBe("PASS: 8/8 checks passed");
    expect(r.severity).toBe("ok");
    expect(r.alert).toBeNull();
    expect(r.peg.status).toBe("pass");
    expect(r.rate.status).toBe("pass");
    expect(r.freshness.status).toBe("pass");
    expect(r.ethUsd?.status).toBe("pass");
    expect(r.sequencer?.status).toBe("pass");
    expect(r.chains).toEqual([
      { id: "base", label: "Base", chainId: 8453, passed: 6, total: 6, severity: "ok" },
      { id: "ethereum", label: "Ethereum", chainId: 1, passed: 2, total: 2, severity: "ok" },
    ]);
    expect(r.markdown.split("\n")[0]).toBe("**VeriYield Chainlink monitor: PASS** (PASS: 8/8 checks passed; severity ok)");
    expect(r.markdown.split("\n")).toHaveLength(4 + 8);
  });

  it("isolates a dead chain: its checks fail with the error, the other chain still passes", () => {
    const r = buildMonitorReport(cfg, [decodeChain(chain, null, "rpc timeout"), goodL1], NOW);
    expect(r.severity).toBe("critical");
    expect(r.failedChecks).toHaveLength(6);
    expect(r.chains[1]).toMatchObject({ passed: 2, total: 2, severity: "ok" });
    expect(r.checks.find((c) => c.name === "base:usdc-usd:price")?.detail).toBe("Base USDC/USD read failed: rpc timeout");
    expect(r.peg.status).toBe("fail");
    expect(r.alert).toContain("[CRITICAL] 6 of 8 checks failed");
  });

  it("is only a warning when the sole failure is a stale ETH feed", () => {
    const r = buildMonitorReport(cfg, [{ ...goodBase, feeds: [goodBase.feeds[0]!, goodFeed(3_000_00000000n, 99_999)] }, goodL1], NOW);
    expect(r.failedChecks).toEqual(["base:eth-usd:freshness"]);
    expect(r.severity).toBe("warning");
  });

  it("handles missing readings and stays JSON-serializable", () => {
    const r = buildMonitorReport(cfg, [], NOW);
    expect(r.ok).toBe(false);
    expect(() => JSON.stringify(r)).not.toThrow();
  });

  it("names checks uniquely and slugs pairs", () => {
    expect(pairSlug("USDC/USD")).toBe("usdc-usd");
    const names = chainChecks(chain, goodBase, cfg, NOW).map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
