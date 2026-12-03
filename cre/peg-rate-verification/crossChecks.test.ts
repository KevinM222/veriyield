import { describe, expect, it } from "vitest";
import type { ChainConfig, MonitorConfig } from "./config";
import { buildMonitorReport, crossChainSpreadCheck, type ChainReadings } from "./monitor";
import type { FeedReading } from "./multicall";

const NOW = 1_700_000_000;
const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const usdc = { pair: "USDC/USD", kind: "stablecoin" as const, address: A(1), decimals: 8, heartbeatSeconds: 86_400, minPrice: 0.98, maxPrice: 1.02, source: "t" };
const eth = { ...usdc, pair: "ETH/USD", kind: "asset" as const, address: A(2), minPrice: 100, maxPrice: 100_000 };
const mk = (id: string, chainId: number): ChainConfig => ({ id, label: id, chainName: "ethereum-mainnet", chainId, multicall3: A(99), feeds: [usdc, eth] });
const feed = (answer: bigint, age = 60): Extract<FeedReading, { ok: true }> => ({ ok: true, answer, startedAt: BigInt(NOW - age), updatedAt: BigInt(NOW - age), decimals: 8 });
const USD = (x: number) => BigInt(Math.round(x * 1e8));
const read = (u: number, e: number): ChainReadings => ({ feeds: [feed(USD(u)), feed(USD(e))] });

const cfg: MonitorConfig = {
  primaryChain: "a",
  apyMin: 0,
  apyMax: 0.25,
  stalenessMarginSeconds: 3600,
  sequencerGracePeriodSeconds: 3600,
  chains: [mk("a", 1), mk("b", 2), mk("c", 3)],
  crossChecks: [
    { pair: "USDC/USD", warnSpreadBps: 50, criticalSpreadBps: 200 },
    { pair: "ETH/USD", warnSpreadBps: 200 },
  ],
};
const byName = (r: ReturnType<typeof buildMonitorReport>, n: string) => r.checks.find((c) => c.name === n)!;

describe("crossChainSpreadCheck", () => {
  const cc = { pair: "USDC/USD", warnSpreadBps: 50, criticalSpreadBps: 200 };
  it("passes when chains agree and reports spread with the low/high chain", () => {
    const c = crossChainSpreadCheck(cc, [{ chain: "a", price: 1.0 }, { chain: "b", price: 1.0002 }, { chain: "c", price: 0.9999 }]);
    expect(c.status).toBe("pass");
    expect(c.name).toBe("cross:usdc-usd:spread");
    expect(c.detail).toContain("3.00 bps");
    expect(c.detail).toContain("low c 0.9999");
    expect(c.detail).toContain("high b 1.0002");
  });
  it("is a warning between warn and critical, critical above critical", () => {
    const w = crossChainSpreadCheck(cc, [{ chain: "a", price: 1 }, { chain: "b", price: 1.01 }]);
    expect([w.status, w.severity]).toEqual(["fail", "warning"]);
    const c = crossChainSpreadCheck(cc, [{ chain: "a", price: 1 }, { chain: "b", price: 1.03 }]);
    expect([c.status, c.severity]).toEqual(["fail", "critical"]);
  });
  it("uses the median (even count: mean of middle two) as the denominator", () => {
    // 1, 1, 1.004, 1.004 -> median 1.002, spread 0.004/1.002 = 39.92 bps
    const c = crossChainSpreadCheck(cc, [1, 1, 1.004, 1.004].map((p, i) => ({ chain: `c${i}`, price: p })));
    expect(c.detail).toContain("39.92 bps");
    expect(c.status).toBe("pass");
  });
  it("never goes critical without a critical threshold", () => {
    const c = crossChainSpreadCheck({ pair: "ETH/USD", warnSpreadBps: 200 }, [{ chain: "a", price: 3000 }, { chain: "b", price: 4000 }]);
    expect([c.status, c.severity]).toEqual(["fail", "warning"]);
  });
  it("fails (warning) with too few healthy readings and ignores non-finite/zero prices", () => {
    const c = crossChainSpreadCheck(cc, [{ chain: "a", price: 1 }, { chain: "b", price: Number.NaN }, { chain: "c", price: 0 }]);
    expect([c.status, c.severity]).toEqual(["fail", "warning"]);
    expect(c.detail).toContain("got 1");
    expect(crossChainSpreadCheck({ ...cc, minChains: 3 }, [{ chain: "a", price: 1 }, { chain: "b", price: 1 }]).status).toBe("fail");
  });
});

describe("cross-checks in buildMonitorReport", () => {
  it("adds one check per configured pair and passes on agreeing chains", () => {
    const r = buildMonitorReport(cfg, [read(1, 3000), read(1.0001, 3001), read(0.9999, 2999)], NOW);
    expect(byName(r, "cross:usdc-usd:spread").status).toBe("pass");
    expect(byName(r, "cross:eth-usd:spread").status).toBe("pass");
    expect(r.ok).toBe(true);
  });
  it("flags a de-peg on one chain as critical divergence while each chain stays in its own band", () => {
    // 1.015 and 0.985 are both inside 0.98-1.02, but 300 bps apart.
    const r = buildMonitorReport(cfg, [read(1, 3000), read(1.015, 3000), read(0.985, 3000)], NOW);
    expect(r.checks.filter((c) => c.name.endsWith(":usdc-usd:price")).every((c) => c.status === "pass")).toBe(true);
    const x = byName(r, "cross:usdc-usd:spread");
    expect([x.status, x.severity]).toEqual(["fail", "critical"]);
    expect(r.severity).toBe("critical");
    expect(r.alert).toContain("cross:usdc-usd:spread");
  });
  it("excludes a chain whose own price check failed (no double counting)", () => {
    // Chain c reads 0.5: its own price check fails (critical), the cross-check compares only a and b.
    const r = buildMonitorReport(cfg, [read(1, 3000), read(1.0001, 3000), read(0.5, 3000)], NOW);
    expect(byName(r, "c:usdc-usd:price").status).toBe("fail");
    const x = byName(r, "cross:usdc-usd:spread");
    expect(x.status).toBe("pass");
    expect(x.detail).toContain("across 2 chains");
  });
  it("excludes a stale reading even when its price is in band", () => {
    // Chain c's 1.015 is in band but 2 days old; comparing it would raise a false divergence.
    const stale: ChainReadings = { feeds: [feed(USD(1.015), 2 * 86_400), feed(USD(3000))] };
    const r = buildMonitorReport(cfg, [read(1, 3000), read(1.0001, 3000), stale], NOW);
    expect(byName(r, "c:usdc-usd:price").status).toBe("pass");
    expect(byName(r, "c:usdc-usd:freshness").status).toBe("fail");
    const x = byName(r, "cross:usdc-usd:spread");
    expect(x.status).toBe("pass");
    expect(x.detail).toContain("across 2 chains");
  });
  it("excludes out-of-band and unreadable readings", () => {
    const stale: ChainReadings = { feeds: [feed(USD(1.03), 999_999), feed(USD(3000))] };
    const broken: ChainReadings = { feeds: [{ ok: false, error: "reverted" }, { ok: false, error: "reverted" }] };
    const r = buildMonitorReport(cfg, [read(1, 3000), stale, broken], NOW);
    // stale chain's price is out of band too (1.03) so it is excluded by its failing price check.
    const x = byName(r, "cross:usdc-usd:spread");
    expect(x.status).toBe("fail");
    expect(x.detail).toContain("got 1");
  });
  it("adds no cross-checks when none are configured", () => {
    const r = buildMonitorReport({ ...cfg, crossChecks: undefined }, [read(1, 3000), read(1, 3000), read(1, 3000)], NOW);
    expect(r.checks.some((c) => c.name.startsWith("cross:"))).toBe(false);
  });
});
