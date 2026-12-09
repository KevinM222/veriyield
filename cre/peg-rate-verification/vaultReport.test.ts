import { describe, expect, it } from "vitest";
import { buildReport, checkFreshness, rollup, RAY, type CheckEntry } from "./report";
import {
  buildVaultReport,
  checkVaultAsset,
  checkVaultNotShutdown,
  checkVaultTotals,
  feedFreshnessCheck,
} from "./vaultReport";

const USDC = "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f";

describe("checkVaultAsset", () => {
  it("passes on a case-insensitive match", () => {
    expect(checkVaultAsset(USDC.toLowerCase(), USDC).status).toBe("pass");
  });
  it("fails on a different, malformed, or missing address", () => {
    expect(checkVaultAsset("0x0000000000000000000000000000000000000001", USDC).status).toBe("fail");
    expect(checkVaultAsset("0x1234", USDC).status).toBe("fail");
    expect(checkVaultAsset(null, USDC).actual).toBeNull();
  });
});

describe("checkVaultTotals", () => {
  const bounds = { min: 0.99, max: 2 };
  it("passes a 1.0 share price", () => {
    const r = checkVaultTotals(10_000_000n, 10_000_000n, bounds);
    expect(r.status).toBe("pass");
    expect(r.sharePrice).toBe(1);
    expect(r.reason).toBe("ok");
  });
  it("passes a vault that has earned yield", () => {
    expect(checkVaultTotals(10_500_000n, 10_000_000n, bounds).sharePrice).toBeCloseTo(1.05, 6);
  });
  it("passes an empty vault with share price 1.0", () => {
    const r = checkVaultTotals(0n, 0n, bounds);
    expect(r.status).toBe("pass");
    expect(r.reason).toBe("empty-vault");
    expect(r.sharePrice).toBe(1);
  });
  it("fails assets without shares, a loss, an implausible gain, and unreadable values", () => {
    expect(checkVaultTotals(5n, 0n, bounds).reason).toBe("assets-without-shares");
    expect(checkVaultTotals(9_000_000n, 10_000_000n, bounds).status).toBe("fail");
    expect(checkVaultTotals(30_000_000n, 10_000_000n, bounds).reason).toBe("share-price-out-of-band");
    expect(checkVaultTotals(null, 10n, bounds).reason).toBe("unreadable");
    expect(checkVaultTotals(10n, undefined, bounds).readable).toBe(false);
  });
});

describe("checkVaultNotShutdown", () => {
  it("passes only on an explicit false", () => {
    expect(checkVaultNotShutdown(false).status).toBe("pass");
    expect(checkVaultNotShutdown(true).status).toBe("fail");
    expect(checkVaultNotShutdown(null).status).toBe("fail");
  });
});

describe("buildVaultReport", () => {
  const now = 1_700_000_000n;
  const input = {
    feed: { answer: 99_983_100n, decimals: 8, updatedAt: now - 55_000n, maxAgeSeconds: 90_000 },
    nowSeconds: now,
    pegMin: 0.98,
    pegMax: 1.02,
    vault: {
      asset: USDC,
      expectedAsset: USDC,
      totalAssets: 10_000_000n,
      totalSupply: 10_000_000n,
      isShutdown: false,
      sharePriceMin: 0.99,
      sharePriceMax: 2,
    },
  };

  it("passes with six named checks and no alert", () => {
    const r = buildVaultReport(input);
    expect(r.checks.map((c) => c.name)).toEqual([
      "sepolia-usdc-feed-positive",
      "sepolia-usdc-feed-freshness",
      "sepolia-usdc-peg",
      "vault-asset",
      "vault-totals-share-price",
      "vault-not-shutdown",
    ]);
    expect(r.summary).toBe("PASS: 6/6 checks passed");
    expect(r.severity).toBe("ok");
    expect(r.alert).toBeNull();
    expect(r.failedChecks).toEqual([]);
  });

  it("raises a critical alert naming the wrong-asset check", () => {
    const r = buildVaultReport({ ...input, vault: { ...input.vault, asset: "0x0000000000000000000000000000000000000001" } });
    expect(r.ok).toBe(false);
    expect(r.severity).toBe("critical");
    expect(r.failedChecks).toEqual(["vault-asset"]);
    expect(r.alert).toContain("[CRITICAL] 1 of 6 checks failed");
  });

  it("downgrades a stale-feed-only failure to a warning", () => {
    const r = buildVaultReport({ ...input, feed: { ...input.feed, updatedAt: now - 200_000n } });
    expect(r.failedChecks).toEqual(["sepolia-usdc-feed-freshness"]);
    expect(r.severity).toBe("warning");
  });

  it("fails closed when vault reads are unavailable, and stays JSON-serializable", () => {
    const r = buildVaultReport({ ...input, vault: { ...input.vault, asset: null, totalAssets: null, isShutdown: null } });
    expect(r.failedChecks).toEqual(["vault-asset", "vault-totals-share-price", "vault-not-shutdown"]);
    expect(() => JSON.stringify(r)).not.toThrow();
  });
});

describe("rollup severity and alert (shared with the mainnet report)", () => {
  const mk = (name: string, status: "pass" | "fail", severity: "critical" | "warning"): CheckEntry => ({
    name,
    status,
    severity,
    detail: `${name} detail`,
  });

  it("is ok with a null alert when everything passes", () => {
    const r = rollup([mk("a", "pass", "critical")]);
    expect(r).toMatchObject({ ok: true, severity: "ok", alert: null, failedChecks: [] });
  });

  it("is critical if any failed check is critical, else warning", () => {
    expect(rollup([mk("a", "fail", "warning"), mk("b", "fail", "critical")]).severity).toBe("critical");
    expect(rollup([mk("a", "fail", "warning"), mk("b", "pass", "critical")]).severity).toBe("warning");
  });

  it("keeps the mainnet summary text and adds severity fields to buildReport", () => {
    const now = 1_700_000_000n;
    const base = {
      answer: 99_979_446n,
      decimals: 8,
      updatedAt: now - 100n,
      nowSeconds: now,
      liquidityRate: RAY / 20n,
      pegMin: 0.98,
      pegMax: 1.02,
      apyMin: 0,
      apyMax: 0.25,
      maxAgeSeconds: 90_000,
    };
    const ok = buildReport(base);
    expect(ok.summary).toBe("PASS: 3/3 checks passed");
    expect(ok.severity).toBe("ok");
    expect(ok.alert).toBeNull();
    const depeg = buildReport({ ...base, answer: 95_000_000n });
    expect(depeg.summary).toBe("FAIL: 2/3 checks passed (failed: usdc-peg)");
    expect(depeg.severity).toBe("critical");
    expect(depeg.alert).toContain("[CRITICAL]");
    expect(buildReport({ ...base, updatedAt: now - 200_000n }).severity).toBe("warning");
  });
});

describe("buildVaultReport read failures and markdown", () => {
  const now = 1_700_000_000n;
  const base = {
    feed: { answer: 99_983_100n, decimals: 8, updatedAt: now - 100n, maxAgeSeconds: 90_000 },
    nowSeconds: now,
    pegMin: 0.98,
    pegMax: 1.02,
    vault: {
      asset: USDC,
      expectedAsset: USDC,
      totalAssets: 10_000_000n,
      totalSupply: 10_000_000n,
      isShutdown: false,
      sharePriceMin: 0.99,
      sharePriceMax: 2,
    },
  };

  it("fails the three feed checks with the read error but keeps the vault checks", () => {
    const r = buildVaultReport({ ...base, feed: { answer: null, decimals: null, updatedAt: null, maxAgeSeconds: 90_000, error: "rpc down" } });
    expect(r.failedChecks).toEqual(["sepolia-usdc-feed-positive", "sepolia-usdc-feed-freshness", "sepolia-usdc-peg"]);
    expect(r.checks[0]!.detail).toBe("Sepolia USDC/USD read failed: rpc down");
    expect(r.checks.filter((c) => c.name.startsWith("vault-")).every((c) => c.status === "pass")).toBe(true);
  });

  it("shows per-read vault errors in the details", () => {
    const r = buildVaultReport({
      ...base,
      vault: { ...base.vault, asset: null, isShutdown: null, errors: { asset: "call reverted", isShutdown: "timeout" } },
    });
    expect(r.checks.find((c) => c.name === "vault-asset")!.detail).toBe("vault asset() read failed: call reverted");
    expect(r.checks.find((c) => c.name === "vault-not-shutdown")!.detail).toContain("timeout");
  });

  it("includes a markdown table with one row per check", () => {
    const r = buildVaultReport(base);
    const lines = r.markdown.split("\n");
    expect(lines[0]).toBe("**VeriYield Base Sepolia vault: PASS** (PASS: 6/6 checks passed; severity ok)");
    expect(lines).toHaveLength(4 + 6);
  });
});

describe("sepolia feed early warning (heartbeat overdue -> warning, near the vault cutoff -> critical)", () => {
  const now = 1_796_400_000;
  // Real Base Sepolia numbers: heartbeat 86,400 s, vault cutoff 90,000 s (BaseConstants.STALENESS), 300 s grace, 900 s headroom.
  const feed = (age: number | null, extra: Record<string, unknown> = {}) => ({
    answer: 99_963_457n,
    decimals: 8,
    updatedAt: age == null ? null : BigInt(now - age),
    maxAgeSeconds: 90_000,
    heartbeatSeconds: 86_400,
    lateGraceSeconds: 300,
    criticalHeadroomSeconds: 900,
    ...extra,
  });
  const check = (age: number | null, extra: Record<string, unknown> = {}) => {
    const f = feed(age, extra);
    return feedFreshnessCheck(f, checkFreshness(f.updatedAt, now, f.maxAgeSeconds));
  };

  it.each([
    [0, "pass", "warning"],
    [86_017, "pass", "warning"], // the live reading at 06:51 ET on 4 Dec 2026 (23.89 h)
    [86_400, "pass", "warning"], // exactly the heartbeat
    [86_700, "pass", "warning"], // end of the grace
    [86_701, "fail", "warning"], // first second of "late"
    [89_099, "fail", "warning"],
    [89_100, "fail", "critical"], // 900 s before the cutoff
    [89_999, "fail", "critical"],
    [90_000, "fail", "critical"], // the cutoff itself: the hook rejects at age > 90,000, so it is the last open second
    [90_001, "fail", "critical"],
    [200_000, "fail", "critical"],
  ])("age %i s -> %s (%s)", (age, status, severity) => {
    const c = check(age);
    expect(c.name).toBe("sepolia-usdc-feed-freshness");
    expect(c.status).toBe(status);
    expect(c.severity).toBe(severity);
  });

  it("detail states the age, the heartbeat, the cutoff and the time left", () => {
    expect(check(86_017).detail).toContain("updated 86017s ago");
    expect(check(86_017).detail).toContain("heartbeat 86400s, vault stops accepting deposits at 90000s (3983s = 1h06m left)");
    expect(check(88_000).detail).toContain("88000s ago");
    expect(check(88_000).detail).toContain("is 1600s past its heartbeat");
    expect(check(89_500).detail).toContain("will stop accepting deposits unless the feed updates");
    expect(check(91_000).detail).toContain("passed 1000s ago");
    expect(check(91_000).detail).toContain("has stopped accepting deposits");
  });

  it("thresholds come from the inputs, not constants", () => {
    // 2-hour heartbeat, 1 h margin, no grace, 10 min headroom
    const x = { maxAgeSeconds: 10_800, heartbeatSeconds: 7_200, lateGraceSeconds: 0, criticalHeadroomSeconds: 600 };
    expect(check(7_200, x).status).toBe("pass");
    expect(check(7_201, x)).toMatchObject({ status: "fail", severity: "warning" });
    expect(check(10_199, x).severity).toBe("warning");
    expect(check(10_200, x)).toMatchObject({ status: "fail", severity: "critical" });
  });

  it("without a heartbeat it is the old binary check against maxAgeSeconds (warning)", () => {
    const x = { heartbeatSeconds: undefined };
    expect(check(89_999, x)).toMatchObject({ status: "pass", severity: "warning" });
    expect(check(90_001, x)).toMatchObject({ status: "fail", severity: "warning" });
  });

  it("an unreadable or missing round is a failure and a feed read error keeps its message", () => {
    expect(check(null).status).toBe("fail");
    const e = check(10, { error: "rpc down" });
    expect(e.detail).toBe("Sepolia USDC/USD read failed: rpc down");
  });

  it("flows into the report: late = warning alert, near cutoff = critical alert, healthy = none", () => {
    const base = {
      nowSeconds: BigInt(now),
      pegMin: 0.98,
      pegMax: 1.02,
      vault: { asset: USDC, expectedAsset: USDC, totalAssets: 10_000_000n, totalSupply: 10_000_000n, isShutdown: false, sharePriceMin: 0.99, sharePriceMax: 2 },
    };
    const run = (age: number) => buildVaultReport({ ...base, feed: feed(age) });
    expect(run(86_017).severity).toBe("ok");
    const late = run(88_000);
    expect(late.severity).toBe("warning");
    expect(late.failedChecks).toEqual(["sepolia-usdc-feed-freshness"]);
    expect(late.alert).toContain("[WARNING]");
    const near = run(89_500);
    expect(near.severity).toBe("critical");
    expect(near.alert).toContain("[CRITICAL]");
    expect(near.checks).toHaveLength(6); // no extra check, existing names unchanged
  });
});
