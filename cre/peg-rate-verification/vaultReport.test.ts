import { describe, expect, it } from "vitest";
import { buildReport, rollup, RAY, type CheckEntry } from "./report";
import {
  buildVaultReport,
  checkVaultAsset,
  checkVaultNotShutdown,
  checkVaultTotals,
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
